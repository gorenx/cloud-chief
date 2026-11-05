import { gte } from "semver";
import type { CatalogSnapshot } from "../contracts/skills";
import { ids, policy, version } from "../contracts/skills";
import { insist, Problem, sha256 } from "../http/problems";
export async function listCatalog(
  snapshot: CatalogSnapshot,
  params: URLSearchParams,
) {
  const q = (params.get("q") ?? "").trim().toLowerCase();
  const category = params.get("category") ?? "";
  insist(
    q.length <= 200 && category.length <= 80,
    400,
    "query_invalid",
    "The catalog filter is too long.",
  );
  const limit = params.has("limit")
    ? Number(params.get("limit"))
    : policy.pageSize;
  insist(
    Number.isInteger(limit) && limit > 0 && limit <= policy.pageMaximum,
    400,
    "query_invalid",
    "Use a supported page size.",
  );
  const client = params.get("impactVersion");
  if (client) version.parse(client);
  const platform = params.get("platform");
  insist(
    !platform || ["darwin", "linux", "win32"].includes(platform),
    400,
    "query_invalid",
    "Unsupported platform filter.",
  );
  const query = await sha256(
    JSON.stringify({ q, category, client, platform, limit }),
  );
  let after = "";
  if (params.has("cursor")) {
    try {
      const cursor = JSON.parse(atob(params.get("cursor")!));
      insist(
        cursor.query === query && typeof cursor.after === "string",
        400,
        "cursor_invalid",
        "The cursor does not match these filters.",
      );
      insist(
        cursor.revision === snapshot.revision,
        409,
        "catalog_changed",
        "The catalog changed. Refresh the list.",
      );
      after = ids.parse(cursor.after);
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem(
        400,
        "cursor_invalid",
        "The catalog cursor is invalid.",
      );
    }
  }
  const items = snapshot.packages
    .filter(
      (p) =>
        p.listed &&
        p.id > after &&
        (!q || `${p.title} ${p.summary}`.toLowerCase().includes(q)) &&
        (!category || p.category === category),
    )
    .filter((p) =>
      snapshot.releases.some(
        (r) =>
          r.packageId === p.id &&
          r.downloadable &&
          (!client || gte(client, r.manifest.minImpactVersion)) &&
          (!platform || r.manifest.platforms.includes(platform as "darwin")),
      ),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const page = items.slice(0, limit);
  return {
    items: page,
    catalogRevision: snapshot.revision,
    nextCursor:
      items.length > limit
        ? btoa(
            JSON.stringify({
              revision: snapshot.revision,
              query,
              after: page.at(-1)!.id,
            }),
          )
        : null,
  };
}
export function publicPackage(snapshot: CatalogSnapshot, id: string) {
  const pkg = snapshot.packages.find((p) => p.id === id);
  insist(pkg, 404, "package_not_found", "The package was not found.");
  insist(pkg.listed, 410, "package_unlisted", "This package is not listed.");
  return {
    ...pkg,
    releases: snapshot.releases
      .filter((r) => r.packageId === id && r.downloadable)
      .map((r) => ({
        id: r.id,
        version: r.version,
        manifest: r.manifest,
        manifestDigest: r.manifestDigest,
        publishedAt: r.publishedAt,
      })),
  };
}
