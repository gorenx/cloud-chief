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

/** Discovery retains publication metadata; availability is qualified on download. */
export async function listSkills(
  snapshot: CatalogSnapshot,
  params: URLSearchParams,
) {
  const q = (params.get("q") ?? "").trim().toLowerCase();
  const category = params.get("category") ?? "";
  const client = params.get("impactVersion") ?? "";
  const platform = params.get("platform") ?? "";
  const limit = params.has("limit")
    ? Number(params.get("limit"))
    : policy.pageSize;
  insist(
    q.length <= 200 &&
      category.length <= 80 &&
      Number.isInteger(limit) &&
      limit > 0 &&
      limit <= policy.pageMaximum,
    400,
    "query_invalid",
    "Invalid catalog query.",
  );
  if (client) version.parse(client);
  insist(
    !platform || ["darwin", "linux", "win32"].includes(platform),
    400,
    "query_invalid",
    "Unsupported platform filter.",
  );
  const query = await sha256(
    JSON.stringify({ q, category, client, platform, limit }),
  );
  const maximum = snapshot.releases.reduce(
    (highest, release) => Math.max(highest, release.publication),
    0,
  );
  let publicationBound = maximum;
  let after = "";
  if (params.has("cursor")) {
    try {
      const raw = params.get("cursor")!;
      insist(
        raw.length <= 4096,
        400,
        "cursor_invalid",
        "Invalid catalog cursor.",
      );
      const cursor = JSON.parse(atob(raw));
      insist(
        cursor.query === query &&
          Number.isSafeInteger(cursor.bound) &&
          cursor.bound >= 0 &&
          cursor.bound <= maximum &&
          typeof cursor.after === "string" &&
          /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(cursor.after),
        400,
        "cursor_invalid",
        "The cursor does not match this query.",
      );
      publicationBound = cursor.bound;
      after = cursor.after;
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem(400, "cursor_invalid", "Invalid catalog cursor.");
    }
  }
  // Choose each package's latest compatible release at the fixed upper bound.
  const releases = new Map<string, CatalogSnapshot["releases"][number]>();
  for (const release of snapshot.releases) {
    if (
      release.publication > publicationBound ||
      (client && !gte(client, release.manifest.minImpactVersion)) ||
      (platform && !release.manifest.platforms.includes(platform as "darwin"))
    )
      continue;
    if (
      (releases.get(release.packageId)?.publication ?? 0) < release.publication
    )
      releases.set(release.packageId, release);
  }
  const categories = [
    ...new Set(
      [...releases.values()].map((release) => release.catalogCategory),
    ),
  ].sort();
  const items = [...releases.values()]
    .flatMap((release) =>
      release.manifest.skills.map((skill) => ({
        provider: "impact",
        packageId: release.packageId,
        releaseId: release.id,
        skillKey: skill.key,
        name: skill.name,
        description: skill.description,
        version: release.version,
        manifestDigest: release.manifestDigest,
        packageName: release.catalogTitle,
        category: release.catalogCategory,
      })),
    )
    .filter(
      (item) =>
        (!q ||
          `${item.name} ${item.description} ${item.packageName}`
            .toLowerCase()
            .includes(q)) &&
        (!category || item.category === category),
    )
    .sort((a, b) => {
      const left = `${a.packageId}/${a.skillKey}`;
      const right = `${b.packageId}/${b.skillKey}`;
      return left < right ? -1 : left > right ? 1 : 0;
    })
    .filter((item) => `${item.packageId}/${item.skillKey}` > after);
  const page = items.slice(0, limit);
  return {
    items: page,
    categories,
    publicationBound,
    nextCursor:
      items.length > limit
        ? btoa(
            JSON.stringify({
              query,
              bound: publicationBound,
              after: `${page.at(-1)!.packageId}/${page.at(-1)!.skillKey}`,
            }),
          )
        : null,
  };
}
