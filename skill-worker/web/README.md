# Skill web publisher

Same-origin React administration app built by Vite. Its style extends the existing Cloud Chief admin. It owns page/form state, fixed draft generations and query ordering, never business authority or account secrets.

| File | Responsibility |
| --- | --- |
| [src/main.tsx](src/main.tsx) | React entry |
| [src/App.tsx](src/App.tsx) | Existing-account sign-in, package/version views, management actions and retained-operation recovery |
| [src/PublishForm.tsx](src/PublishForm.tsx) | Immutable publication draft, declared compatibility and package content review |
| [src/api.ts](src/api.ts) | Same-origin typed HTTP client and safe errors |
| [src/prepare-package.ts](src/prepare-package.ts) | Bounded, cancellable-lifetime preparation worker bridge |
| [src/package-worker.ts](src/package-worker.ts) | Confined ZIP normalization, YAML parsing, file manifests and SHA-256 |
| [src/styles.css](src/styles.css) | Responsive administration surfaces, states and accessibility |
| [index.html](index.html) | Document entry |
| [vite.config.ts](vite.config.ts) | Asset build and optional local API proxy |
| [package.json](package.json), [tsconfig.json](tsconfig.json) | Locked direct dependencies, scripts and TS options |

`pnpm dev` uses port 5174; `pnpm build` emits ignored `dist/` for the Worker's static-assets binding. Runtime schemas/policy are shared with [../src/contracts](../src/contracts/README.md). Account credentials are forwarded only to existing Auth, session cookies are HttpOnly, and localStorage only retains publication requests/IDs for reconciliation. Archive files are not persisted by the browser across reloads; resuming an upload requires selecting the original ZIP.

[src/intents.ts](src/intents.ts) owns local recovery records keyed separately by publisher and operation. It preserves other tabs' requests when one completes, and checks the server owner before migrating legacy single-request storage. Cookie writes carry the fixed displayed publisher subject through the shared contract header; the Worker checks it against authenticated identity. The in-memory exclusion flag owns submission concurrency; React busy state is its UI projection.
