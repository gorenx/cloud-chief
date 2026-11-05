# Auth acceptance

[password.acceptance.ts](password.acceptance.ts) starts isolated local D1/Worker services and a controlled HTTP email provider, then drives installed Chrome. It covers current-password changes, rejection/input retention, unknown committed replies, session revocation, localization, responsive layout, generic recovery acknowledgments, delivered framework links, reset without old password, token reuse/expiry and framework rate limits. It runs [../scripts/smoke.ts](../scripts/smoke.ts) against the same isolated environment for session/JWT/discovery/CORS and actual OAuth login/consent/code/refresh/revocation regression.

Build `auth-web` first and run `pnpm --filter cloud-chief-auth-worker test:password`. Local artifacts live under ignored `dist/password-check/`; real account credentials and production mail are not used.
