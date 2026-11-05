import type { Release, CatalogSnapshot } from "../contracts/skills";
import { insist, Problem } from "../http/problems";
export function availableRelease(
  s: CatalogSnapshot,
  packageId: string,
  releaseId: string,
): Release {
  const pkg = s.packages.find((p) => p.id === packageId);
  const release = s.releases.find(
    (r) => r.id === releaseId && r.packageId === packageId,
  );
  insist(
    pkg && release,
    404,
    "release_not_found",
    "The release was not found.",
  );
  insist(
    pkg.listed && release.downloadable,
    410,
    "release_unavailable",
    "This release is not available for new downloads.",
  );
  return release;
}
export async function streamArtifact(
  request: Request,
  release: Release,
  bucket: R2Bucket,
) {
  const etag = `"${release.artifactDigest}"`;
  const headers = new Headers({
    "content-type": "application/zip",
    "cache-control": "private, no-store",
    "accept-ranges": "bytes",
    etag,
    "content-disposition": `attachment; filename="${release.packageId}-${release.version}.zip"`,
  });
  const head = await bucket.head(release.artifactKey);
  insist(
    head &&
      head.size === release.artifactSize &&
      head.checksums.toJSON().sha256 === release.artifactDigest,
    503,
    "artifact_unavailable",
    "The fixed release object is unavailable. Retry later.",
  );
  if (request.method === "HEAD") {
    headers.set("content-length", String(head.size));
    return new Response(null, { headers });
  }
  let range: R2Range | undefined;
  let offset = 0;
  let length = head.size;
  const raw = request.headers.get("range");
  const ifRange = request.headers.get("if-range");
  if (raw && (!ifRange || ifRange === etag)) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(raw);
    const invalid = () =>
      new Response(null, {
        status: 416,
        headers: {
          ...Object.fromEntries(headers),
          "content-range": `bytes */${head.size}`,
        },
      });
    if (!match || (!match[1] && !match[2])) return invalid();
    if (!match[1]) {
      const suffix = Number(match[2]);
      if (!Number.isSafeInteger(suffix) || suffix < 1) return invalid();
      length = Math.min(suffix, head.size);
      offset = head.size - length;
    } else {
      offset = Number(match[1]);
      const end = match[2] ? Number(match[2]) : head.size - 1;
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(end) ||
        offset >= head.size ||
        end < offset
      )
        return invalid();
      length = Math.min(end, head.size - 1) - offset + 1;
    }
    range = { offset, length };
    headers.set(
      "content-range",
      `bytes ${offset}-${offset + length - 1}/${head.size}`,
    );
  }
  const object = await bucket.get(release.artifactKey, {
    ...(range ? { range } : {}),
    onlyIf: { etagMatches: head.etag },
  });
  if (!object || !("body" in object))
    throw new Problem(
      503,
      "artifact_unavailable",
      "The fixed release changed during download. Retry the same release.",
      true,
    );
  headers.set("content-length", String(length));
  return new Response(object.body, { status: range ? 206 : 200, headers });
}
