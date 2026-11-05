# Skill catalog

[catalog.ts](catalog.ts) owns public listing qualification, compatibility filters, manifest projection and catalog-revision cursor checks. Consumes record snapshots, owns no mutable state, and never treats cloud publication as device installation. HTTP routes are in [../http](../http/README.md).
