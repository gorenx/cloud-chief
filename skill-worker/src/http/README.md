# HTTP entry

[application.ts](application.ts) composes routes, runtime schemas, publisher/user gates, origin checks, bounded JSON input and static-asset routing. It invokes catalog/publishing/download use cases; it does not decide their state transitions. [problems.ts](problems.ts) provides safe errors and SHA-256 fingerprints. [../index.ts](../index.ts) is the Worker entry. Public and management responses are explicitly projected; API failures never fall through to SPA HTML.
