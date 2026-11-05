# Skill downloads

[downloads.ts](downloads.ts) qualifies current package/release availability and serves exact immutable objects with GET/HEAD, single ranges and If-Range fallback. Authentication is enforced before this module by the HTTP boundary. It validates R2 checksums and identity, owns no sessions, and returns private/no-store responses without sharing bucket credentials or object addresses.
