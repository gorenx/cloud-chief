import type { Manifest } from "../contracts/skills";
import { insist, Problem } from "../http/problems";
export interface Artifacts {
  key(manifest: Manifest): string;
  verify(manifest: Manifest): Promise<void>;
  receive(
    manifest: Manifest,
    body: ReadableStream,
    contentLength: number,
  ): Promise<void>;
}
export class R2Artifacts implements Artifacts {
  constructor(private readonly bucket: R2Bucket) {}
  key(manifest: Manifest) {
    return `artifacts/sha256/${manifest.artifact.sha256}.zip`;
  }
  async verify(manifest: Manifest) {
    const object = await this.bucket.head(this.key(manifest));
    if (!object)
      throw new Problem(
        409,
        "artifact_missing",
        "Upload the fixed package before publishing.",
      );
    const checksum = object.checksums.toJSON().sha256;
    insist(
      object.size === manifest.artifact.size &&
        checksum === manifest.artifact.sha256,
      409,
      "artifact_mismatch",
      "The stored package does not match its manifest.",
    );
  }
  async receive(
    manifest: Manifest,
    body: ReadableStream,
    contentLength: number,
  ) {
    insist(
      contentLength === manifest.artifact.size,
      400,
      "artifact_size",
      "The upload size must match the prepared manifest.",
    );
    try {
      await this.bucket.put(this.key(manifest), body, {
        onlyIf: new Headers({ "If-None-Match": "*" }),
        sha256: manifest.artifact.sha256,
        httpMetadata: { contentType: "application/zip" },
      });
    } catch {
      // A lost storage response can follow a successful conditional write.
      try {
        await this.verify(manifest);
        return;
      } catch (error) {
        if (error instanceof Problem && error.code === "artifact_mismatch")
          throw error;
        throw new Problem(
          503,
          "artifact_upload_unconfirmed",
          "The upload could not be confirmed. Inspect the original operation before retrying the same package.",
          true,
        );
      }
    }
    await this.verify(manifest);
  }
}
