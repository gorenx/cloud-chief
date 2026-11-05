# Auth web

React/Vite browser application deployed with Workers Static Assets on the Auth origin. Radix Themes owns visual controls and focus states; React Router owns routes; the Better Auth React/OAuth clients own requests and signed OAuth continuation. Browser input, pending results and reset tokens are ephemeral page state. The Worker alone authorizes writes.

- [src/main.tsx](src/main.tsx): browser entry and styles.
- [src/App.tsx](src/App.tsx): shared layout and route composition.
- [src/auth-client.ts](src/auth-client.ts): official client configuration; automatic write retries disabled.
- [src/copy.tsx](src/copy.tsx): English/Chinese projection and language choice.
- [src/controls.tsx](src/controls.tsx): labeled Radix fields, native confirmation validation and feedback.
- [src/credential-pages.tsx](src/credential-pages.tsx): sign-in, registration, fixed localized password-completion reasons and local callback validation.
- [src/password-pages.tsx](src/password-pages.tsx): signed-in changes, recovery requests and token-based reset; confirmed password mutations navigate to sign-in, while unknown results retain inputs without replay.
- [src/account-pages.tsx](src/account-pages.tsx): account view, sign-out and OAuth consent.
- [src/styles.css](src/styles.css): restrained dark/amber layout matching Skill management.
- [index.html](index.html), [vite.config.ts](vite.config.ts), [package.json](package.json), [tsconfig.json](tsconfig.json): build and development configuration. Copy [.env.example](.env.example) to `.env.production` to inject the optional public Skill URL, or provide `VITE_SKILLS_URL` in the build environment. No secret belongs in Vite variables.
- [../contracts/README.md](../contracts/README.md), [../locales/README.md](../locales/README.md): shared pure values and localized resources.
- [../test/password.acceptance.ts](../test/password.acceptance.ts), [../scripts/smoke.ts](../scripts/smoke.ts): real Chrome recovery and OAuth regression.

Run `pnpm --filter auth-web build` before the Worker or acceptance tests. Start Vite with `pnpm --filter auth-web dev` alongside the local Auth Worker. Production serves the same compiled app through the Worker's ASSETS binding, keeping cookies and API requests same-origin.
