# Auth contracts

[passwords.ts](passwords.ts) declares password bounds, page paths and recovery lifetime/transport timeout. Better Auth consumes the bounds and expiry; browser forms consume paths and input bounds; the mail adapter consumes the timeout. This module has no platform, UI or persistence dependency.

[http.ts](http.ts) declares the 64 KiB Auth API body bound and 32-entry OAuth collection bound. Hono consumes the byte limit before parsing; native Auth middleware consumes collection fields before endpoint validation.
