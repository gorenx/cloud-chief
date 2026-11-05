# Skill contracts

[skills.ts](skills.ts) owns runtime request/manifest validation, immutable public values, supported actions and input budgets. Consumed by HTTP, domain use cases and the web publisher. It has no D1, R2, Auth or renderer state. Versions are validated with SemVer and JSON with Zod.
