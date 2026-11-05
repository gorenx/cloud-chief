# Skill adapters

| File | Boundary |
| --- | --- |
| [environment.ts](environment.ts) | Worker binding and existing-Auth configuration types |
| [records.ts](records.ts) | D1 catalog-only reads, scoped publication receipts, direct receipt lookup, CRUD and atomic generation-guarded batches; no business decisions |
| [artifacts.ts](artifacts.ts) | Content-addressed R2 paths, conditional creation, declared checksum and size verification |
| [identity.ts](identity.ts) | Existing Auth account session/token bridge, configured JWKS verification and publisher subject list, host-only HTTPS cookies and rate-limit propagation |

Adapters implement consumer contracts. They own technical identities and configuration only; no independent user database or management token exists. Slow R2/Auth calls are outside metadata transactions. Credentials and opaque sessions never enter manifests, records or ordinary logs.
