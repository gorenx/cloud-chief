import { expect, it } from "vitest";
import { listSkills } from "../src/catalog/catalog";
import type { CatalogSnapshot, Release } from "../src/contracts/skills";
const release = (
  publication: number,
  packageId: string,
  name: string,
): Release => ({
  id: `${packageId}-${publication}`,
  packageId,
  version: `${publication}.0.0`,
  publication,
  catalogTitle: `Title ${publication}`,
  catalogSummary: "Summary",
  catalogCategory: `category-${publication}`,
  manifest: {
    schemaVersion: 1,
    packageId,
    releaseId: `${packageId}-${publication}`,
    version: `${publication}.0.0`,
    license: "MIT",
    notes: "",
    runtime: "",
    minImpactVersion: "0.1.0",
    platforms: ["darwin"],
    skills: [{ key: "review", name, description: "Review", entry: "SKILL.md" }],
    files: [],
    artifact: { sha256: "a".repeat(64), size: 1, mediaType: "application/zip" },
  },
  manifestDigest: "b".repeat(64),
  artifactKey: "private",
  artifactDigest: "a".repeat(64),
  artifactSize: 1,
  downloadable: true,
  publishedAt: "2026-11-06T00:00:00Z",
});
it("continues a fixed publication while new versions arrive", async () => {
  const snapshot: CatalogSnapshot = {
    revision: 2,
    packages: [],
    releases: [release(1, "a", "review"), release(2, "b", "review")],
  };
  const first = await listSkills(snapshot, new URLSearchParams({ limit: "1" }));
  snapshot.releases.push(release(3, "a", "changed"), release(4, "aa", "new"));
  snapshot.revision = 4;
  const next = await listSkills(
    snapshot,
    new URLSearchParams({ limit: "1", cursor: first.nextCursor! }),
  );
  expect(next.items.map((item) => item.packageId)).toEqual(["b"]);
  expect(next.publicationBound).toBe(2);
  expect(next.nextCursor).toBeNull();
  const refreshed = await listSkills(
    snapshot,
    new URLSearchParams({ limit: "1" }),
  );
  expect(refreshed.items[0].name).toBe("changed");
  expect(refreshed.publicationBound).toBe(4);
  expect(first.items[0].packageName).toBe("Title 1");
  await expect(
    listSkills(
      snapshot,
      new URLSearchParams({ limit: "2", cursor: first.nextCursor! }),
    ),
  ).rejects.toThrow();
});
it("filters historical metadata within the original publication", async () => {
  const snapshot: CatalogSnapshot = {
    revision: 2,
    packages: [],
    releases: [release(1, "a", "review"), release(2, "b", "review")],
  };
  const first = await listSkills(
    snapshot,
    new URLSearchParams({ limit: "1", q: "review" }),
  );
  snapshot.releases.push(release(3, "b", "different"));
  snapshot.revision++;
  const next = await listSkills(
    snapshot,
    new URLSearchParams({ limit: "1", q: "review", cursor: first.nextCursor! }),
  );
  expect(next.items[0].name).toBe("review");
  expect(next.items[0].packageName).toBe("Title 2");
});
