# Skill verification

- [worker.test.ts](worker.test.ts): real workerd D1/R2 bindings, generated EdDSA JWT signatures and controlled Auth transport; authority separation, session origin checks, immutable/idempotent publication, cancellation, D1 conflict rollback, revision cursors, ranges and availability.
- [browser.acceptance.ts](browser.acceptance.ts): separate local instances of the existing auth-worker and new skill-worker with generated isolated fixtures; real account login/JWKS, browser ZIP preparation/publication, lost publication response and reload recovery, public discovery, authenticated range download, unlisting, logout and mobile overflow checks. Screenshots are saved below ignored `dist/browser-check`.
- [../vitest.config.ts](../vitest.config.ts): local Worker bindings and migrations. No production credentials or cloud resources are used.

Build the web app first. The browser check uses installed Google Chrome through Playwright; it creates private temporary configuration and cleans only its own processes. Tests do not prove production deployment, installed desktop integration or real skill execution.
