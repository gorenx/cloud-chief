# Cloud Chief Auth Worker

Better Auth + Cloudflare Worker + D1 authentication service.

This Worker provides:

- Email/password sign up and sign in
- Better Auth session cookies
- JWT issuing and JWKS verification
- OAuth Provider endpoints
- Optional Google/GitHub social login
- React/Vite account pages built with Radix Themes and the official Better Auth client
- Signed-in password changes and email recovery through the existing Better Auth endpoints

## Setup

Install dependencies from the repo root:

```bash
pnpm install
```

Create a D1 database:

```bash
pnpm --filter cloud-chief-auth-worker run db:create
```

Copy the returned `database_id` into `auth-worker/wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "cloud-chief-auth"
database_id = "your-d1-database-id"
```

Create a Better Auth secret:

```bash
openssl rand -base64 32
```

For local development, put it in `auth-worker/.dev.vars`:

```env
BETTER_AUTH_SECRET="your-random-secret"
```

For production:

```bash
pnpm --filter cloud-chief-auth-worker exec wrangler secret put BETTER_AUTH_SECRET
```

Apply D1 migrations:

```bash
pnpm --filter cloud-chief-auth-worker run db:migrate:local
pnpm --filter cloud-chief-auth-worker run db:migrate:remote
```

Start locally:

```bash
pnpm --filter cloud-chief-auth-worker dev
```

Default local URL:

```txt
http://localhost:8790
```

## Web App Usage

Your app can call the Better Auth endpoints directly.

### Sign Up

```ts
await fetch("https://auth.example.com/api/auth/sign-up/email", {
  method: "POST",
  headers: { "content-type": "application/json" },
  credentials: "include",
  body: JSON.stringify({
    name: "Alice",
    email: "alice@example.com",
    password: "strong-password",
  }),
});
```

### Sign In

```ts
await fetch("https://auth.example.com/api/auth/sign-in/email", {
  method: "POST",
  headers: { "content-type": "application/json" },
  credentials: "include",
  body: JSON.stringify({
    email: "alice@example.com",
    password: "strong-password",
  }),
});
```

Better Auth will set a session cookie. When the frontend and auth worker are on different origins, always use:

```ts
credentials: "include"
```

### Get Current Session

```ts
const res = await fetch("https://auth.example.com/api/session", {
  credentials: "include",
});

const session = await res.json();
```

Example response:

```json
{
  "authenticated": true,
  "session": {
    "user": {
      "id": "user-id",
      "email": "alice@example.com",
      "name": "Alice"
    }
  }
}
```

### Sign Out

```ts
await fetch("https://auth.example.com/api/auth/sign-out", {
  method: "POST",
  credentials: "include",
});
```

## JWT Usage

If another API or Worker needs Bearer-token auth, exchange the session cookie for a JWT:

```ts
const res = await fetch("https://auth.example.com/api/auth/token", {
  credentials: "include",
});

const { token } = await res.json();
```

Then call your API:

```ts
await fetch("https://api.example.com/api/protected", {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
```

The auth worker exposes JWKS at:

```txt
https://auth.example.com/api/auth/jwks
```

Protected example routes in this Worker:

```txt
GET /api/protected/session
GET /api/protected/jwt
```

## OAuth Provider Usage

This Worker can act as an OAuth/OIDC provider for third-party clients.

Useful endpoints:

```txt
GET  /api/auth/oauth2/authorize
POST /api/auth/oauth2/token
POST /api/auth/oauth2/introspect
POST /api/auth/oauth2/revoke
GET  /api/auth/oauth2/userinfo
POST /api/auth/oauth2/register
GET  /api/auth/.well-known/openid-configuration
GET  /.well-known/oauth-authorization-server/api/auth
```

The OAuth consent page is:

```txt
/consent
```

That page is used when an OAuth client asks the user to approve access.

## Account web and password recovery

The browser app lives in [web/](web/README.md), separately from [src/app.ts](src/app.ts) routing and [src/auth.ts](src/auth.ts) business authentication. Vite compiles static assets; Cloudflare Workers Static Assets serves them on the same origin as `/api/auth/*`. API, discovery and health routes execute first; unknown API paths return JSON 404 rather than the SPA. `/api/info` exposes the service description.

Pages: `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/change-password`, `/consent` and the account home `/`. Forgot-password links work without completing the sign-in form. Signed-in changes require the old password. Recovery links let the owner choose a new password without the old password.

Better Auth owns reset tokens, 30-minute validity, single use and password rules. The decorated native database adapter atomically commits password changes/resets, advances the grant checkpoint, revokes OAuth refresh grants and removes all ordinary sessions. Success clears authentication cookies and returns to sign-in. The UI keeps inputs on failure and blocks automatic repetition after an unknown password-write result. The native framework rate limiter uses D1 so its counters survive Worker restarts and are shared across instances. Previously issued JWTs retain their existing expiry. See [PASSWORDS.md](PASSWORDS.md) for state and failure contracts.

[resend adapter](src/recovery-mail.ts) sends the framework-generated link through Resend with native fetch, bounded timeout and a token-digest idempotency key. Production needs `RESEND_API_KEY` as a Worker Secret and `MAIL_FROM` as a public setting. `RESEND_API_URL` accepts only an isolated loopback test endpoint when Auth is also loopback. The verified sender is `Impact <no-reply@mail.angoren.com>`; receiving is disabled and existing root-domain mail records remain unchanged. No key belongs in Vite variables.

### Source index

- [web/README.md](web/README.md): React routes, forms, styled components and build configuration.
- [contracts/README.md](contracts/README.md): shared pure password limits and paths.
- [locales/README.md](locales/README.md): English/Chinese page and email resources.
- [test/README.md](test/README.md): isolated Worker/D1, controlled mail transport and real Chrome acceptance.
- [src/password-credentials.ts](src/password-credentials.ts): native adapter decoration, atomic D1 credential/revocation commits, expected-hash comparison and late session issuance rejection.
- [src/request-policy.ts](src/request-policy.ts): native pre-validation collection limits, mandatory reauthentication and successful-mutation cookie cleanup.
- [src/oauth-grants.ts](src/oauth-grants.ts): monotonic grant checkpoint reads and native request-scoped issuance guard.
- [migrations/0002_rate_limit.sql](migrations/0002_rate_limit.sql): native framework rate-limit rows.
- [migrations/0003_oauth_revocations.sql](migrations/0003_oauth_revocations.sql): per-user recovery generation and timestamp.
- [scripts/smoke.ts](scripts/smoke.ts): existing protocol smoke migrated to TypeScript and real React-page login/consent. It creates a test user, deletes its OAuth client and revokes its sessions. The test user record remains for isolated database cleanup.
- [wrangler.toml](wrangler.toml), [wrangler.production.toml](wrangler.production.toml): local and production bindings, public settings and static assets.

## Verification — 2026-11-05

Type checks cover Worker, browser and acceptance scripts. Build passed with a 2,524.73 KiB Worker bundle (407.51 KiB gzip), 49 ms measured Cloudflare startup, browser JS 318.93 kB (102.29 kB gzip), and Radix/browser CSS 697.02 kB (82.63 kB gzip). These are observed artifacts, not performance thresholds.

Isolated real Chrome, local Worker/D1 and controlled email provider acceptance passed signed-in changes, incorrect current passwords, retained inputs, confirmation, session revocation, lost committed replies, English/Chinese copy, 390px layout, anonymous account privacy, delivered reset links, reset without the old password, old/new password login, consumed/expired links and the native rate limiter. The existing session/JWT/JWKS/discovery/CORS and actual OAuth PKCE login/consent/code replay/refresh/revocation regression also passed. Artifacts: ignored `dist/password-check/83fca0a2-40bc-4e89-b9e6-03e2f4821a20/`. Skill's 13 runtime tests and separate real local browser publication/download acceptance also passed after the shared Auth changes.

Production version `90a6c2bb-7afc-4590-b974-3fca5a364feb` is active at 100% on [auth.angoren.com](https://auth.angoren.com). Existing D1, Auth issuer, JWKS key and stored secrets were preserved; no migration or signing-key rotation was required. Cloudflare confirms `RESEND_API_KEY` remains a `secret_text` binding and `MAIL_FROM` is configured. The verified Resend domain is `mail.angoren.com`; the key itself and its Resend permission scope were not read.

Read-only production checks passed health, recovery/reset pages and `/api/info` (200), unknown API JSON 404, no-store/no-referrer recovery headers, the original JWKS key, Chinese login/recovery/reset-link errors, anonymous change-password return through sign-in, and Skill's recovery redirect. Real Chrome recorded no page errors or horizontal overflow at 390px. Screenshots and check summary: ignored `../skill-worker/dist/live-auth/`. No real account password was changed and no production reset email was requested during acceptance; actual inbox delivery and the owner's password reset remain user-driven.

## Social Login

Google and GitHub login are enabled only when both client ID and client secret are configured.

`wrangler.toml`:

```toml
[vars]
GOOGLE_CLIENT_ID = "..."
GITHUB_CLIENT_ID = "..."
```

Secrets:

```bash
pnpm --filter cloud-chief-auth-worker exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm --filter cloud-chief-auth-worker exec wrangler secret put GITHUB_CLIENT_SECRET
```

## Important Config

`BETTER_AUTH_URL` should be the public URL of this auth worker.

```toml
[vars]
BETTER_AUTH_URL = "https://auth.example.com"
FRONTEND_URL = "https://app.example.com"
TRUSTED_ORIGINS = "https://app.example.com,https://auth.example.com"
```

For local development:

```toml
BETTER_AUTH_URL = "http://localhost:8790"
FRONTEND_URL = "http://localhost:5173"
TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:8790"
```

## Deploy

```bash
pnpm --filter cloud-chief-auth-worker deploy
```

The deploy command builds the web app, applies the production D1 migrations, then uploads the Worker. Migrations are additive and must precede the reviewed Worker version.

## File Layout

```txt
auth-worker/
  web/         # React/Vite account UI
  contracts/   # pure password values
  locales/     # English and Chinese resources
  migrations/0001_better_auth.sql
  src/
    index.ts   # Worker entry
    app.ts     # Hono routes
    auth.ts    # Better Auth config, session, JWT middleware
    config.ts  # URL, origin, env helpers
    http.ts    # response helpers
    types.ts   # shared types
```

## API Reference and Smoke Test

See the [Chinese API reference](../doc/auth-worker-api.zh-CN.md) for credential types, OAuth parameters, deployment validation, and test data cleanup. Build `auth-web` first. With the local Worker running, use `pnpm --filter cloud-chief-auth-worker test:smoke`; set `AUTH_BASE_URL` to test a deployed instance. The smoke test creates a user, deletes its OAuth client, and revokes its sessions. The user record remains for database cleanup.

## Review verification — 2026-11-05

Reviewed and repaired in `c54f389`, after the original feature submission `ae9004e`. Scope: Auth/Skill request handlers, existing-Auth integration, D1/R2 commit and recovery paths, account UI and publication preparation.

| Confirmed issue | Result |
| --- | --- |
| In-memory rate limits reset with an isolate | Better Auth's database backend persists shared counters; a real Worker restart still returns 429 |
| Password recovery left offline OAuth grants usable | The user approved revocation; the reset hook advances the checkpoint, revokes refresh rows and removes ordinary sessions together |
| Rotation/code exchange could overlap recovery and create a later refresh row | Native request hooks compare issuance generations; original authentication timestamps also reject rows created late by an older issuer, while new sign-in/grants remain usable |
| Key-store failures were returned as invalid JWTs | Storage failure is 503; malformed/expired credentials remain 401 without raw internal error details |
| Account/consent pages could be framed and API caching was unspecified | Framing is denied, referrers suppressed and API responses marked no-store |

The grant guard reuses the pinned provider's existing SHA-256/base64url format, native request state and OAuth handlers. It does not implement token rotation or replace the account service. The credential write and revocation batch remain separate commits; unconfirmed results are not automatically replayed. Native framework rate-limit storage configuration is documented in [Better Auth](https://better-auth.com/docs/concepts/rate-limit).

Validation after the repair: all workspace type checks and 288 tests passed, including Auth's 7 checks and Skill's 25. Both Worker/browser builds and dry-run bundles passed. Auth output: 2,530.56 KiB (409.01 KiB gzip); Skill output: 781.21 KiB (130.38 KiB gzip). Browser assets are measured separately in the earlier build sections; these are observations, not new thresholds.

Isolated real Chrome acceptance additionally passed password changes/recovery, consumed and expired links, persisted limits across restart, lost committed reply, locale/mobile rendering and the complete OAuth PKCE flow. The same fixture verified usable OAuth refresh before recovery, refusal afterwards, new sign-in/grant success, and a second recovery updating the existing checkpoint. Artifacts: ignored `dist/password-check/27546bce-8939-4297-90fe-1f8c05704fa2/`. The issuance-overlap and old-issuer cutoff cases use native SDK hooks/controlled storage, rather than claiming a multi-region production race test. Skill's separate local real-browser acceptance also passed; see [its record](../skill-worker/README.md#review-verification--2026-11-05).

This review did not deploy or migrate production. Deployment must apply `0002_rate_limit.sql` and `0003_oauth_revocations.sql` before uploading the repaired Worker; the deploy script now does so. Existing tables, account IDs, signing keys and sender secrets require no replacement. Actual production inbox delivery and real-user password changes are outside these isolated checks.

## Security follow-up — 2026-11-05

Review target: `d64d08c`. The prior 288 passing checks are functional/regression evidence, not a clean security audit. This follow-up also queried published dependency advisories and ran bounded local fault/input probes. No production account, mail, migration or deployment was changed.

- **P1 — incomplete recovery after revocation failure.** Native Better Auth consumes the reset token and changes the credential before `onPasswordReset`. Injecting failure into the revocation D1 batch produced `resetStatus=500`, `newPasswordWorks=true`, `oldSessionStillAuthenticated=true`. The ordinary session and OAuth checkpoint revocation are not durably recoverable after that failure. Signing in with the new password does not prove that old access was removed. The fix needs a durable/recoverable revocation boundary or credential-revision-bound authorization checks, not a swallowed callback error or success inferred from login. Probe: ignored `dist/security-fault-worker.ts` and `dist/security-fault-probe.ts`, using a separate local D1 fixture and controlled mail provider.
- **P1 — unauthenticated input exhaustion surface.** `/api/auth/*` forwards bodies directly to the SDK without a body limit. A 2,097,259-byte signup body reached password validation and returned 400/PASSWORD_TOO_LONG instead of being stopped before parsing. An unauthenticated OAuth registration request containing 1,024 invalid redirect URLs (10,329 bytes) reached array validation and returned an 87,930-byte validation response. This demonstrates reachable unbounded collection/error processing, not an actual production OOM. The locked Zod 4.4.3 falls within [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5); 4.6.6 is the published patched floor. Add an outer request-body bound before native parsing, constrain collection complexity and upgrade the affected validator. Probes: ignored `dist/security-body-probe.ts` and `dist/security-array-probe.ts`.

Advisory triage matters: the Better Auth Magic Link/OAuth-state takeover and OAuth Proxy takeover advisories match the package version, but the configured service does not install those plugins. The OAuth-provider resource-binding advisory has no demonstrated cross-resource escalation here because the provider keeps its default single audience and Skill separately checks its fixed issuer/audience. These are not reported as reproduced account-takeover paths. Hono's CORS ReDoS path is also avoided by the current nonempty allowHeaders configuration. The broader workspace audit includes test/tooling and unrelated-module paths; its total advisory count is not a count of exploitable Worker endpoints.

The findings above were open in `043aad6`; the subsequent repair and deployment below resolve these reproduced paths without a breaking auth-library upgrade.


## Security repair and deployment — 2026-11-05

Implementation: `6037966`; design decisions: `c635e47`, `97c521d`, `672e596`. The native adapter now commits password changes/resets, credential timestamps, grant generation/cutoff, refresh revocation and all session deletion in one D1 batch. Expected-hash comparison rejects stale password writes. Native joined credential snapshots also prevent releasing a newly created password sign-in session after an intervening credential change. Better Auth continues to own password verification/hashing, reset tokens and OAuth protocols. Successful mutations clear cookies and return to sign-in; caller-requested replacement sessions cannot bypass reauthentication. Issued JWTs retain their original expiry.

Hono bounds Auth API bodies at 64 KiB before parsing; native before middleware bounds supported OAuth collections at 32 entries. Hono is pinned to 4.13.11, fflate to 0.8.3 and the affected Zod consumers to 4.6.6. Resolved dependency checks confirmed Better Auth, its core and OAuth provider actually consume Zod 4.6.6 through scoped overrides. Unrelated dependencies and unconfigured plugin advisories are not represented as fixed or as demonstrated exploits.

Local Worker/web/script type checks and both production builds passed. Auth has 10 security checks; Skill has 25 runtime/recovery checks. Across the workspace, 291 tests passed across suites. The parallel workspace command encountered an existing admin default-database lock/timeout; the same 161 admin assertions passed with file parallelism disabled and no extended timeouts. This is not reported as a clean parallel workspace run.

Real local workerd/D1 and Chrome acceptance covered failures before a credential batch, after credential/checkpoint SQL inside that batch, and after a committed batch with a lost reply, for change/reset/passwordless credential creation. Rollbacks retained old authorization and rejected the new credential; committed lost replies removed old sessions. It also covered mandatory sign-in, no retained authentication cookie, unknown browser replies without replay, original OAuth PKCE/rotation/recovery regressions and actual active-refresh rejection after signed-in changes, including `revokeOtherSessions=true` caller input. Local artifact: ignored `dist/password-check/db6950a1-04c4-4496-b1ba-33e40400e99d/`. Stale credential/session races use controlled native adapters, not a claimed multi-region production concurrency test.

Deployed at 19:35 China Standard Time to [auth.angoren.com](https://auth.angoren.com): version `84119727-f138-479a-b5de-6bc3fac5c739`, confirmed at 100% traffic. Remote migration tracking applied idempotent `0001_better_auth.sql` and new `0002_rate_limit.sql`/`0003_oauth_revocations.sql` before deployment. Existing signing keys, Auth/Resend secrets, sending address and bindings were retained. The measured Worker is 2,759.34 KiB (449.96 KiB gzip), startup 48 ms; web JS 319.00 kB (102.39 kB gzip), CSS 696.87 kB (82.58 kB gzip). These are observed artifacts, not newly invented limits.

Live HTTP and real Chrome checks passed: health, session rejection, JWT/JWKS and retained key ID, discovery, unknown API 404, framing/cache headers, anonymous change-page redirect, Chinese recovery, fixed completion-reason rendering, 390px layout and no page errors. A 2 MiB request was rejected with 413; the formerly amplifying 1,024-entry OAuth request returned 400 with an 89-byte error. Both custom domains and new versions were read back from Cloudflare. Artifacts: ignored `../skill-worker/dist/deploy/security-repair-99576898-3ffd-4a69-b66c-436153ab8ca6/` and `security-repair-versions.json` in that deploy directory. No production account/password, real inbox delivery or publication was used for acceptance; actual mutations were exercised in the isolated local environment.

## Creation desktop sign-in

The desktop opens `/creation-desktop/google` with its per-attempt S256 challenge and state. Configure the Google Web OAuth client in this Worker using the existing provider secret bindings and register the issuer's exact `/api/auth/callback/google` HTTPS redirect. Better Auth returns a single-use handoff through `com.angoren.creation://auth/callback`. The native client exchanges it at `POST /api/auth/electron/token` and confirms the independent bearer session with get-session.

An active bearer session can request `POST /api/tokens/creation-desktop` for the fixed resource `https://angoren.com/resources/creation-desktop-api`. Its subject comes from the server session. Strict OAuth mode disables this resource endpoint. Ordinary resource tokens retain their original audience. See [protocol identifiers](contracts/creation-desktop.ts), [browser flow](web/src/desktop-sign-in.tsx) and [isolated provider and D1 regression](test/desktop-sign-in.test.ts).

Production uses the Worker secret bindings `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Set both on the deployment target before enabling the browser flow.

Run `pnpm test:desktop-browser` for the [Chrome desktop handoff check](test/desktop-browser.acceptance.ts). It uses built web assets and isolated requests.

Users who receive `account_not_linked` can sign in to their existing Impact account and select **Link Google** with the same email. The account page reads back the linked provider before reporting success. Implementation `d7655fd` passed the Worker/D1 suite and both Chrome page tests. Production version `5e864035-8a11-481b-9f9f-ecb9612266f2` received 100% of traffic. Linking the original real account and returning to the desktop still require the owner to sign in.
