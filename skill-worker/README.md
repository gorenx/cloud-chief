# Skill Worker

Official Impact skill distribution with a same-origin web publishing app. Cloud metadata is public, package bytes require an existing Auth user JWT, and publishing additionally requires membership in `PUBLISHER_SUBS`. There is no new account database, management token or password store.

## Boundaries and layout

| Path | Responsibility |
| --- | --- |
| [src/index.ts](src/index.ts) | Worker entry and application assembly |
| [src/http](src/http/README.md) | HTTP routes, request boundaries and safe responses |
| [src/contracts](src/contracts/README.md) | Runtime schemas, public values and package policy |
| [src/catalog](src/catalog/README.md) | Public discovery, compatibility and revision-bound cursors |
| [src/publishing](src/publishing/README.md) | Fixed intents, publication, cancellation and retained receipts |
| [src/downloads](src/downloads/README.md) | Authenticated byte serving and HTTP range semantics |
| [src/adapters](src/adapters/README.md) | D1 transactions, immutable R2 and existing Auth integration |
| [web](web/README.md) | React management UI, ZIP inspection and publication recovery |
| [migrations/0001_skills.sql](migrations/0001_skills.sql) | Independent D1 metadata schema; no foreign keys or business triggers |
| [test](test/README.md) | Runtime integration and isolated real-Auth browser acceptance |
| [IMPLEMENTATION.md](IMPLEMENTATION.md) | Scope, responsibilities and verification contract |
| [PRODUCT.md](PRODUCT.md) / [DESIGN.md](DESIGN.md) | Confirmed UI purpose and inherited administration style |
| [wrangler.toml](wrangler.toml) | Local binding names, auth configuration and static assets |
| [wrangler.production.toml](wrangler.production.toml) | Explicit production Auth, resources and skills.angoren.com custom domain |
| [package.json](package.json), [tsconfig.json](tsconfig.json), [vitest.config.ts](vitest.config.ts) | Build, type and runtime test configuration |

D1 owns package/version metadata, listings, technical generations and operation receipts. Private R2 owns immutable ZIP objects. A catalog-generation unique index guards each atomic D1 batch; R2 calls stay outside the metadata transaction. There is no R2/D1/client distributed transaction. The Worker never executes a skill, and cloud publication never claims local installation success.

## Local development

From the repository root:

```sh
pnpm install
pnpm --dir skill-worker/web build
pnpm --filter skill-worker db:migrate:local
pnpm --filter skill-worker dev
```

The Worker defaults to `http://127.0.0.1:8792` and serves the built web app. Optional UI hot reload: `pnpm --dir skill-worker/web dev` at port 5174, proxying API requests to the Worker. Build assets before running runtime tests or Worker checks that consume them.

Configure the existing Auth service in `wrangler.toml` or a local override:

- `AUTH_BASE_URL`: existing Auth service origin. HTTPS is required outside loopback development.
- `AUTH_JWT_ISSUER`, `AUTH_JWT_AUDIENCE`, `AUTH_JWKS_URL`: values matching its existing JWT contract. The key URL must belong to the configured Auth origin.
- `PUBLISHER_SUBS`: comma-separated existing Auth user IDs, not emails. Empty denies all management access.
- `WEB_ORIGIN`: additional trusted local UI origin. Production normally uses only the Worker's own origin.

The sign-in form forwards credentials to existing `/api/auth/sign-in/email`, retains its opaque session in a host-only HttpOnly/SameSite cookie, and exchanges that session at `/api/auth/token` for each protected management request. JWTs are verified before subject authorization. The browser never stores account tokens in localStorage. API/CI callers can provide an existing user JWT directly; the same subject allowlist applies. No cloud management or R2 credentials belong in the browser.

Public browsing works without login. Each artifact GET, HEAD and Range request validates the JWT and current listing/download availability. Bytes use `private, no-store`. The R2 bucket must remain private, with no public custom domain or r2.dev access. Authenticated download is independent of the web management cookie.

## Management workflow

Sign in with an allowed existing account. Choose a ZIP with one or more standard `SKILL.md` files, review parsed skills and files, and fill package metadata, compatibility, license and release notes. Browser preparation runs in a dedicated worker with bounded expansion. It normalizes ordinary-file archive entries and removes link attributes, then creates a fixed manifest and SHA-256. A stable key defaults to the skill name; `metadata.impact-skill-key` preserves identity when renaming a skill.

A publication operation is retained before the first request, then prepared, uploaded and committed. The ZIP is immutable after publication. Interrupted responses retain the original operation ID and offer status checking, original-ZIP resume and cancellation. Resume regenerates the same normalized ZIP using a fixed timestamp and verifies the original digest. Version forms bind the originally selected package generation, so refreshing cannot silently replace an editing baseline.

Listing changes, recommendation and download availability use the same retained operation contract. Disable a current recommended release only after unlisting the package or recommending another available version. Unlisting blocks new downloads but does not delete objects, revoke previously transferred bytes or modify installed desktop versions. Operation history exposes durable outcomes; no permanent deletion or cleanup is added.

## API

| Endpoint | Access / behavior |
| --- | --- |
| `GET /health` | Public service check |
| `GET /admin/auth/recovery` | Public redirect to the configured Auth password-recovery page |
| `GET /v1/skills/packages` | Public catalog: q/category/platform/impactVersion/limit/cursor |
| `GET /v1/skills/packages/:packageId` | Public package and available version details |
| `GET /v1/skills/packages/:packageId/releases/:releaseId` | Public fixed manifest and download endpoint |
| `GET, HEAD /v1/skills/packages/:packageId/releases/:releaseId/artifact` | Existing user JWT; fixed bytes / single Range |
| `POST /admin/auth/sign-in`, `POST /admin/auth/sign-out` | Existing account session bridge; trusted-origin checks |
| `GET /admin/v1/session`, `GET /admin/v1/catalog` | Verified publisher; management identity and catalog |
| `POST /admin/v1/skills/operations` | Prepare fixed publish/listing/recommendation/availability request |
| `GET /admin/v1/skills/operations/:id` | Inspect the original receipt |
| `PUT /admin/v1/skills/operations/:id/artifact` | Upload declared bytes with fixed Content-Length and SHA-256 |
| `POST /admin/v1/skills/operations/:id/commit` | Publish or apply original prepared action |
| `POST /admin/v1/skills/operations/:id/cancel` | Cancel if not already committed |

Exact payloads and limits are owned by [contracts](src/contracts/skills.ts). Every error has an English message, code, requestId and retryable classification. Unknown writes must be inspected with the original ID. No internal R2 key appears in public responses. The cloud service checks declared upload bytes; trusted publishing clients and desktop receivers separately inspect archive semantics.

## Checks and deployment

```sh
pnpm --filter skill-worker typecheck
pnpm --filter skill-worker test
pnpm --filter skill-worker build
pnpm --filter skill-worker test:browser
```

The browser check requires locally installed Google Chrome and starts its own isolated Auth/Skill instances with temporary D1/R2 data under ignored `dist/`. It generates disposable account credentials without printing them, captures desktop/mobile screenshots and stops only its own processes. It does not access production resources or user databases.

`build` builds web assets and produces a Wrangler dry-run bundle. Local checks do not deploy or apply remote migrations. Cloud Chief's existing admin may manage infrastructure discovery/deployment but does not own these business records.

Production is explicitly configured in `wrangler.production.toml`: `skills.angoren.com`, existing `auth.angoren.com`, private `skill` R2 storage and a separate `skill` D1 database. Local configuration remains separate. The production database ID and authorized accounts' verified Auth subjects are configured. Production disables workers.dev and preview URLs. With an authorized Cloudflare credential in the deployment environment, apply migrations with `pnpm --filter skill-worker db:migrate:remote` and deploy with `pnpm --filter skill-worker deploy`; deployment builds the web assets first.

Deployment requires account-scoped D1 Edit, Workers deployment/custom-domain and R2 permissions. The initial D1 denial was resolved using the updated local credential; the infrastructure admin's older database-stored credential was not modified. R2 creation briefly lost connectivity; the bucket was checked as absent before retrying. No credentials were written to source or verification records.

## Local verification — 2026-11-05

On macOS arm64, backend and web type checks passed, along with 13 runtime integration tests using local workerd D1/R2. The workspace regression passed 268 tests before the final additional R2 lost-response case; the final 13-test Skill suite includes that case.

The real local Auth/browser acceptance passed account login and JWT/JWKS verification, ZIP publication, recovery after a committed response is lost and the page reloads, anonymous browsing, authenticated range download, unlisting, logout and a 390px mobile layout. Desktop, mobile, preparation, operation and recovery screenshots are retained in ignored `dist/browser-check/eec79af5-60ed-4b3c-929b-f26ad43fa5a7/`.

The final build produced a Worker bundle of 778.51 KiB (129.71 KiB gzip), a main web script of 322.98 kB (97.11 kB gzip), CSS of 10.80 kB (3.03 kB gzip), and a separate 213.03 kB package-preparation worker. These are measured artifacts, not performance acceptance thresholds. Representative maximum-size packages, desktop installation and script execution remain unverified.

## Production verification — 2026-11-05

Deployed to [skills.angoren.com](https://skills.angoren.com) at 14:52 China Standard Time. Cloudflare reports version `c37b5306-cd0a-49bf-89a2-7fb027d7905f` at 100% traffic and the enabled custom domain with a certificate ID. Dedicated D1 `skill` (`0bc6c3c9-6eb6-4b49-9113-1d55325e14b8`) has migration `0001_skills.sql` applied. Dedicated R2 `skill` has its managed public URL disabled and no custom domains. Production bindings and both publisher subjects were re-read from Cloudflare after deployment.

Live Google Chrome checks passed HTTPS page loading, the sign-in screen, health and anonymous empty catalog (200), unauthenticated management/download denial (401), invalid credential rejection through existing Auth (401), public Auth Ed25519 JWKS (200), and rejection of a forged JWT with the current Auth key ID (401). No page errors or horizontal overflow at 390px were observed. Screenshots are retained in ignored `dist/deploy/production-desktop.png` and `production-mobile.png`.

The catalog is empty; no production skill, test account or login session was created. Successful publisher login, production publication and authenticated artifact bytes still require an actual account session and package. Their complete workflow passed the isolated local acceptance, which does not replace production acceptance. Skill has no independent password store. Its anonymous login page now links through `GET /admin/auth/recovery` to the existing Auth email recovery page.

Follow-up deployment `1570f87c-9ca6-4c1b-be46-6ce3c1be0983` is active at 100% after adding the recovery link. Worker output is 778.71 KiB (129.78 KiB gzip). The 13 runtime checks and isolated real-browser workflow passed again; artifacts are under ignored `dist/browser-check/3ba744aa-8feb-4272-8255-ccc20550441e/`. Live checks confirm the catalog remains public, the recovery redirect reaches `https://auth.angoren.com/forgot-password`, Chinese recovery renders correctly, and the 390px page has no overflow or script errors. Auth recovery configuration and its actual inbox-delivery limitation are recorded in [Auth verification](../auth-worker/README.md#verification--2026-11-05).

## Review verification — 2026-11-05

Fix `c54f389` repairs the following confirmed boundaries:

- Cookie mutations carry and verify the displayed publisher subject, preventing an old tab from preparing/changing records as a newly signed-in account. HTTPS cookies use `__Host-`, Secure, HttpOnly, SameSite=Strict and no Domain. Existing HTTPS publishers sign in again; their operation records remain retained.
- Recovery records are separate for each publisher and operation. Completing/cancelling one preserves another tab's original request; legacy records migrate against server ownership. Storage denial cannot crash the account view or permit an unretained write.
- Anonymous catalog/download reads do not fetch private operation history. Publication snapshots load only the original operation; status inspection uses a direct lookup. This reduces unnecessary private-history processing; the old code did not serialize that history in anonymous responses.
- Auth 429 and retry deadlines remain 429. Malformed unsupported JWTs remain 401; key-service outages remain 503. Only the edge-provided address is forwarded for the current same-zone deployment, following [Cloudflare's subrequest header contract](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip-in-worker-subrequests).
- SemVer aliases normalize to one version identity while retaining build metadata; duplicate publication is rejected, including legacy stored aliases. Skill-name/key continuity checks all historical releases, so removal/reintroduction cannot silently change its stable key.
- Oversized input is rejected before loading its bytes; declared and actual inflated sizes are bounded. Environment-file variants and unsupported ZIP names are rejected during preparation. The existing client-side semantic ZIP boundary and independent installer verification requirement remain explicit.

The 25 Worker/recovery tests passed. The real isolated Auth/D1/R2/Chrome flow passed login, environment-file rejection, ZIP publication, lost-commit response/reload reconciliation, a second tab's queued request surviving completion of the original, cancellation, anonymous catalog access, authenticated Range bytes, withdrawal, logout and 390px layout. Latest browser artifacts: ignored `dist/browser-check/56927974-bca8-49fb-abb5-c074561ecd44/`. Debug inspector ports are independently assigned; the initial parallel harness conflict was repaired, without increasing deadlines or weakening checks.

All workspace type checks and 288 tests passed; the final Skill bundle is 781.21 KiB (130.38 KiB gzip), main web JS 325.12 kB (97.72 kB gzip), and preparation worker 213.41 kB. These are measured outputs, not performance acceptance thresholds. This review does not redeploy production, publish a real package or verify desktop installation/script execution.

## Security follow-up — 2026-11-05

Review target: `d64d08c`. **P2 — vulnerable archive parser.** The management app locks fflate 0.8.2 and calls unzipSync on user-selected ZIP bytes. [GHSA-px8p-9vwx-vf98 / CVE-2026-45820](https://github.com/advisories/GHSA-px8p-9vwx-vf98) describes a malformed ZIP64 header that loops before the entry filter can reject it; 0.8.3 is the patched floor. This code path is reachable when a publisher selects an untrusted archive. Its dedicated Web Worker is terminated after 30 seconds, reducing the impact to bounded client-side CPU/availability loss rather than proving a server DoS or code execution. The size/file filter does not remove this parser defect. This was the baseline finding; the subsequent repair below upgrades the parser and verifies this case.

The additional Auth recovery-failure/input-exhaustion findings and advisory reachability distinctions are recorded in [Auth's follow-up](../auth-worker/README.md#security-follow-up--2026-11-05). No source or production deployment was changed in this follow-up.


## Security repair and deployment — 2026-11-05

Implementation `6037966` upgrades fflate to 0.8.3, Zod to 4.6.6 and Hono to 4.13.11. Worker/web checks and 25 runtime/recovery tests passed. Real local Auth/D1/R2/Chrome acceptance passed a tiny malformed ZIP64 archive with a missing required extra field: the actual preparation worker returned `invalid zip data` within five seconds, without relying on its 30-second termination fallback. Existing secret-file rejection, publication, account/multi-tab recovery, lost commit/reload reconciliation, public browsing, authenticated Range download, unlisting, logout and 390px layout passed. Artifacts: ignored `dist/browser-check/dcc23629-fd16-4e72-8030-f70f1b3ce4a1/`.

Deployed at 19:36 China Standard Time to [skills.angoren.com](https://skills.angoren.com): version `620afda4-1c05-4d7a-9769-1343a0ac432a`, confirmed at 100% traffic. No new Skill migration was needed. Existing D1/R2 bindings, both publisher subjects, Auth URLs and the enabled custom domain were retained. Measured Worker: 995.74 KiB (168.55 KiB gzip), startup 16 ms; web JS 345.71 kB (104.91 kB gzip), CSS 10.90 kB (3.06 kB gzip), preparation worker 234.12 kB. The dependency security updates explain these changed artifacts; no size thresholds or features were relaxed.

Live checks passed HTTPS rendering, public catalog, unauthenticated management/download rejection, recovery redirect to existing Auth, Chinese Auth pages and 390px layouts with no script errors. Cloudflare confirmed both repaired services at 100% traffic and both custom domains enabled; Auth/Resend secret binding metadata was retained. Artifacts: ignored `dist/deploy/security-repair-99576898-3ffd-4a69-b66c-436153ab8ca6/` and `dist/deploy/security-repair-versions.json`. Real production password changes, inbox delivery and skill publication were not performed; their respective local acceptance does not replace those production checks. See [Auth's repair record](../auth-worker/README.md#security-repair-and-deployment--2026-11-05) for atomic credential changes, request limits and workspace test isolation details.

## Skill directory publication cache contract

The desktop consumes `GET /v1/skills/catalog`. This endpoint retains a publication
upper bound across pages; later releases do not invalidate its cursor. Release-time
title/summary/category live on immutable release rows. Current download availability
is checked separately. See [implementation](IMPLEMENTATION.md).

Apply [0002_catalog_publications.sql](migrations/0002_catalog_publications.sql) before
deploying this source. Existing releases receive a deterministic baseline and the
metadata available at migration time. This migration and endpoint have local test
coverage; production deployment is recorded below.


## Catalog deployment — 2026-11-06

Source commit: `b3a92df`. Applied production D1 migration
`0002_catalog_publications.sql` successfully; a subsequent remote migration listing
reported no pending migrations. Deployed at 14:29 CST to
[skills.angoren.com](https://skills.angoren.com), version
`2f178acb-c5f4-4c49-b64a-f90e203f1ab3`; Cloudflare confirmed 100% traffic.
Worker upload: 999.75 KiB (169.28 KiB gzip); reported startup: 21 ms.
Existing D1/R2, Auth and publisher bindings were retained.

Live HTTPS checks passed health and management HTML (200), new skill catalog with
client/platform filters (200), old package catalog (200), invalid cursor rejection
(400), and anonymous management/artifact rejection (401). The new catalog returns
`items: []`, `publicationBound: 0`, `nextCursor: null`; no production package or
account was created. Requests used the existing system HTTP proxy after direct
connections timed out, with TLS verification enabled. Authenticated production
publication/download, populated pagination and desktop package installation remain
unverified; local protocol/Worker/Desktop results are separate evidence.
