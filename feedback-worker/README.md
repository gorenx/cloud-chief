# Impact feedback worker

Receives anonymous reports from Impact, publishes public Issues, and provides
receipts. GitHub owns the report and its Issue number. D1 records the submission
identity, digests, pending text, dispatch and reconciliation progress, and
confirmed Issue number. Successful publication clears the pending text.
Impact owns the form and its local submission and acceptance receipt.

| File | Responsibility |
| --- | --- |
| [src/index.ts](src/index.ts) | Ingress, limits, D1 admission, receipt lookup and scheduled publication. |
| [src/feedback-http.ts](src/feedback-http.ts) | Version-one HTTP request and receipt validation. |
| [src/github-issues.ts](src/github-issues.ts) | Scoped installation tokens, literal issue content, and receipt reconciliation. |
| [0001_feedback.sql](migrations/0001_feedback.sql) | Submission and daily budget records. |
| [0002_feedback_reconciliation.sql](migrations/0002_feedback_reconciliation.sql) | Durable reconciliation pagination. |
| [0003_feedback_inbox.sql](migrations/0003_feedback_inbox.sql) | Durable inbox, publication claim, and retry scheduling. |
| [wrangler.toml](wrangler.toml), [wrangler.production.toml](wrangler.production.toml) | Local and production bindings. |
| [test/product-feedback.test.ts](test/product-feedback.test.ts) | HTTP, GitHub, admission, and receipt fault regression. |
| [package.json](package.json), [tsconfig.json](tsconfig.json) | Pinned commands and TypeScript configuration. |

## HTTP contract

`POST /v1/feedback` accepts `submissionId` (UUID v4), `category` (`bug` or
`suggestion`), `title`, and `description`. A bug requires `version`, which is
omitted for a suggestion. Text limits are 120 and 4,000 UTF-16 code units.
The body is limited to 32,768 UTF-8 bytes. The submission and
`GET /v1/feedback/:submissionId` both require a 64-character lowercase
hexadecimal receipt key in `Authorization: Bearer <key>`.

`accepted` confirms durable receipt. Other HTTP 200 states are `missing`,
`limited`, and the legacy `pending` and `rejected` receipts. A POST retry
must match the original receipt key and normalized content. Receipts never
contain report text or GitHub publication state. Existing fingerprints and
Issue markers remain valid across deployments.

The minute-based Cron Trigger drains the durable inbox even if an immediate
background attempt is interrupted. Explicit rejection schedules another try.
An unknown write is reconciled by the original Issue marker before settling.
For backlog diagnostics, aggregate outstanding rows by whether `dispatch_at`
is null and inspect the oldest `attempted_at` and `next_attempt_at` values.

## Deployment

The deployed service is `impact-feedback` at `https://feedback.impact.angoren.com`.
The GitHub App install is scoped to the configured repository, with Issues
write permission. The private key lives in the Worker secret `GITHUB_PRIVATE_KEY`.
Use a dedicated D1 database per feedback repository.

```sh
pnpm --filter impact-feedback-worker typecheck
pnpm --filter impact-feedback-worker test
pnpm --filter impact-feedback-worker db:migrate:remote
pnpm --filter impact-feedback-worker run deploy
```

The test harness uses Node 22.13 or later. For a first deployment or key
rotation, pass `--secrets-file "$IMPACT_FEEDBACK_SECRETS_FILE"` to the deploy
command. Point the variable to a restricted JSON file outside the repository
with a `GITHUB_PRIVATE_KEY` property containing the PEM. Verify the active
version, HTTPS receipt lookup and a specifically authorized public Issue before
distribution.

## Production verification

On 2026-11-23, Worker version `b5c1c019-d082-4de2-9bc1-4877dd9daf94` from
implementation `223adc5` served 100% of traffic with the inbox migration and
minute-based trigger active. The desktop acceptance receipt matched the
submission marker on [Issue #1](https://github.com/gorenx/impact-releases/issues/1).
The corresponding D1 record stored the Issue number and cleared the pending text.
