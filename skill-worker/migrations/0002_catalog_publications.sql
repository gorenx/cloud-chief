ALTER TABLE releases ADD COLUMN publication INTEGER NOT NULL DEFAULT 0;
ALTER TABLE releases ADD COLUMN catalog_title TEXT NOT NULL DEFAULT '';
ALTER TABLE releases ADD COLUMN catalog_summary TEXT NOT NULL DEFAULT '';
ALTER TABLE releases ADD COLUMN catalog_category TEXT NOT NULL DEFAULT '';
WITH ordered AS (SELECT id, ROW_NUMBER() OVER (ORDER BY published_at,id) AS sequence FROM releases)
UPDATE releases SET publication=(SELECT sequence FROM ordered WHERE ordered.id=releases.id),
 catalog_title=(SELECT title FROM packages WHERE packages.id=releases.package_id),
 catalog_summary=(SELECT summary FROM packages WHERE packages.id=releases.package_id),
 catalog_category=(SELECT category FROM packages WHERE packages.id=releases.package_id);
CREATE UNIQUE INDEX releases_publication ON releases(publication);
