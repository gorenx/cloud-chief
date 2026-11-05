CREATE TABLE catalog_state (id INTEGER PRIMARY KEY, generation INTEGER NOT NULL, revision INTEGER NOT NULL);
INSERT INTO catalog_state VALUES (1, 0, 0);
CREATE TABLE catalog_commits (generation INTEGER PRIMARY KEY, operation_id TEXT NOT NULL, step TEXT NOT NULL);
CREATE TABLE packages (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, summary TEXT NOT NULL, category TEXT NOT NULL, generation INTEGER NOT NULL, listed INTEGER NOT NULL, recommended_release_id TEXT, updated_at TEXT NOT NULL);
CREATE TABLE releases (id TEXT PRIMARY KEY, package_id TEXT NOT NULL, version TEXT NOT NULL, manifest TEXT NOT NULL, manifest_digest TEXT NOT NULL, artifact_key TEXT NOT NULL, artifact_digest TEXT NOT NULL, artifact_size INTEGER NOT NULL, downloadable INTEGER NOT NULL, published_at TEXT NOT NULL, UNIQUE(package_id,version));
CREATE INDEX releases_package ON releases(package_id,published_at,id);
CREATE TABLE operations (id TEXT PRIMARY KEY, publisher_id TEXT NOT NULL, fingerprint TEXT NOT NULL, request TEXT NOT NULL, state TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX operations_recent ON operations(created_at,id);
