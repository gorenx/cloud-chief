# Skill Worker implementation contract

This implements the Impact cloud distribution design with the concise worker name skill-worker and a same-origin React management app. Cloud Chief's existing admin does not own skill business records.

The Worker has catalog, publishing and download use cases with D1/R2/auth adapters. D1 owns metadata and receipts, private R2 owns immutable ZIP bytes. Anonymous metadata access and user-authenticated downloads remain separate. Admin sign-in forwards to existing auth-worker, retaining its opaque session only in an HttpOnly cookie. Each management request exchanges the existing session for a verified JWT and checks PUBLISHER_SUBS. There is no new account database or management credential.

All writes use one catalog-generation transaction guard. Operation identities and request fingerprints are retained before uploading. Publication commits release, package, listing and terminal receipt together. Cancellation cannot erase completed publication. Script execution and desktop integration remain outside this Worker batch.

Management consumers: package list/detail, ZIP preparation, publication upload/commit/reconciliation, listing/recommended release/download availability, operation history and cancellation. JSON schemas, policy limits and response types live in contracts. The browser builds a manifest from bounded ZIP contents using existing-format SKILL.md, then the Worker validates the declared manifest and R2 checksum; clients still verify installed content independently.

Before delivery: run D1/R2/JWT integration tests including failures and concurrency, type checks, web build, Worker bundling and actual desktop/mobile browser checks. No production resources are created or deployed without a separate request.

## Review corrections

Public catalog/download reads exclude operation receipts entirely. Publishing reads only its original operation while retaining the same catalog-generation transaction guard. Management cookie writes carry the browser's expected publisher subject, checked against the authenticated subject before invoking the use case; the expectation is a conflict guard, never authorization. Local recovery intents are stored separately by publisher and operation ID. Completing one request removes only that original record, preserving other tabs' requests. Legacy single-intent records migrate only against a loaded management snapshot confirming their owner or absence.

The Auth adapter preserves upstream rate-limit status and its deadline, forwards the edge-provided client IP for same-zone Cloudflare requests and rejects malformed tokens as credentials errors. SemVer input canonicalizes aliases such as a leading v; published version comparisons retain legacy alias equivalence and distinct build metadata. Archive preparation bounds actual inflated bytes as well as declared headers before manifest creation.

Skill identity checks compare all historical releases of the package, including removed skills and disabled/non-recommended versions. HTTPS management cookies use the host-only `__Host-` prefix; existing unprefixed HTTPS cookies are not trusted after this change, so publishers sign in again while their retained requests remain recoverable.

## Desktop catalog revision

The desktop uses `GET /v1/skills/catalog` for individual skill discovery. Pages fix a publication upper bound and sort by package ID and skill key. A later release cannot invalidate that cursor. Each release retains its discovery title, summary and category at publication; changing package metadata cannot rewrite older pages. The existing package API remains for management consumers. Availability is checked again when downloading; cached discovery never grants download permission.

Migration 0002 retains existing releases, assigning a deterministic publication order and taking existing discovery metadata as the legacy baseline. New releases append a sequence inside the existing serialized publication commit. The local implementation was followed by the separately requested production deployment and migration on 2026-11-06; see README.md for the active version and live checks.
