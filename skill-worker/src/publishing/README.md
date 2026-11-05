# Skill publishing

[publishing.ts](publishing.ts) owns fixed operation identity/fingerprint, target-generation qualification, prepare/upload/commit/cancel transitions and terminal receipts. Consumes record and artifact ports. R2 is called before the D1 publication batch, with state rechecked after each external call; no process-local lock or automatic replay of unknown writes is used. Completed operations cannot be cancelled or re-published as new versions under the same identity.
