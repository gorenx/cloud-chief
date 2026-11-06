# Skill catalog

[catalog.ts](catalog.ts) owns public listing qualification, compatibility filters, manifest projection and catalog-revision cursor checks. Consumes record snapshots, owns no mutable state, and never treats cloud publication as device installation. HTTP routes are in [../http](../http/README.md).

The skill-level `/v1/skills/catalog` projection fixes query, publication bound and
package/skill sort position in its cursor. It selects the latest compatible release
within that bound and uses immutable release-time metadata. Download availability is
qualified separately. The older package endpoint retains its existing revision cursor.
