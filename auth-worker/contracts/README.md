# Password contracts

[passwords.ts](passwords.ts) declares password bounds, page paths and recovery lifetime/transport timeout. Better Auth consumes the bounds and expiry; browser forms consume paths and input bounds; the mail adapter consumes the timeout. This module has no platform, UI or persistence dependency.
