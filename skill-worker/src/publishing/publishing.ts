import {
  operationSchema,
  type Manifest,
  type Operation,
  type OperationRequest,
  type Snapshot,
} from "../contracts/skills";
import type { Artifacts } from "../adapters/artifacts";
import {
  updateOperation,
  type Mutation,
  type SkillRecords,
} from "../adapters/records";
import { insist, Problem, sha256 } from "../http/problems";

import { parse as parseVersion } from "semver";
function versionIdentity(value: string) {
  const version = parseVersion(value);
  return version
    ? `${version.version}${version.build.length ? `+${version.build.join(".")}` : ""}`
    : value;
}
const conflictAttempts = 4;
export class SkillPublishing {
  constructor(
    private readonly records: SkillRecords,
    private readonly artifacts: Artifacts,
  ) {}
  private async write(
    id: string,
    step: string,
    decide: (s: Snapshot) => Promise<{
      changes: Mutation[];
      operation: Operation;
      publicChange?: boolean;
    }>,
  ): Promise<Operation> {
    for (let attempt = 0; attempt < conflictAttempts; attempt++) {
      const snapshot = await this.records.read(id);
      const choice = await decide(snapshot);
      if (choice.changes.length === 0) return choice.operation;
      try {
        await this.records.commit(
          snapshot,
          id,
          step,
          choice.changes,
          choice.publicChange,
        );
        return choice.operation;
      } catch (error) {
        if (
          !(error instanceof Problem && error.code === "catalog_conflict") ||
          attempt === conflictAttempts - 1
        )
          throw error;
      }
    }
    throw new Problem(
      409,
      "catalog_conflict",
      "Reconcile the original operation before retrying.",
      true,
    );
  }
  async prepare(input: unknown, publisherId: string) {
    const request = operationSchema.parse(input);
    if (request.action === "publish_release") {
      request.manifest.files.sort((a, b) => a.path.localeCompare(b.path));
      request.manifest.skills.sort((a, b) => a.key.localeCompare(b.key));
      request.manifest.platforms.sort();
    }
    const fingerprint = await sha256(JSON.stringify(request));
    return this.write(request.operationId, "prepare", async (snapshot) => {
      const prior = snapshot.operations.find(
        (o) => o.id === request.operationId,
      );
      if (prior) {
        insist(
          prior.publisherId === publisherId &&
            prior.fingerprint === fingerprint,
          409,
          "operation_conflict",
          "This operation identity belongs to another request.",
        );
        return { changes: [], operation: prior };
      }
      this.validateTarget(snapshot, request);
      const now = new Date().toISOString();
      const operation: Operation = {
        id: request.operationId,
        publisherId,
        fingerprint,
        request,
        state: "prepared",
        result: null,
        createdAt: now,
        updatedAt: now,
      };
      return {
        operation,
        changes: [
          {
            sql: "INSERT INTO operations(id,publisher_id,fingerprint,request,state,result,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            values: [
              operation.id,
              publisherId,
              fingerprint,
              JSON.stringify(request),
              operation.state,
              null,
              now,
              now,
            ],
          },
        ],
      };
    });
  }
  private original(s: Snapshot, id: string, publisherId: string) {
    const operation = s.operations.find((o) => o.id === id);
    insist(
      operation,
      404,
      "operation_not_found",
      "The original operation was not found.",
    );
    insist(
      operation.publisherId === publisherId,
      403,
      "operation_owner",
      "Only the original publisher can change this operation.",
    );
    return operation;
  }
  private validateTarget(s: Snapshot, r: OperationRequest) {
    const id = r.action === "publish_release" ? r.package.id : r.packageId;
    const pkg = s.packages.find((p) => p.id === id);
    insist(
      (pkg?.generation ?? 0) === r.expectedGeneration,
      409,
      "package_conflict",
      "This package changed. Refresh its details before preparing a new action.",
    );
    if (r.action === "publish_release") {
      insist(
        !s.releases.some(
          (v) =>
            v.id === r.manifest.releaseId ||
            (v.packageId === id &&
              versionIdentity(v.version) ===
                versionIdentity(r.manifest.version)),
        ),
        409,
        "release_exists",
        "This release identity or version has already been published.",
      );
      insist(
        !s.packages.some((p) => p.slug === r.package.slug && p.id !== id),
        409,
        "slug_exists",
        "This package slug belongs to another package.",
      );
      for (const skill of r.manifest.skills) {
        const previous = s.releases
          .filter((release) => release.packageId === id)
          .flatMap((release) => release.manifest.skills)
          .filter((candidate) => candidate.name === skill.name);
        insist(
          previous.every((candidate) => candidate.key === skill.key),
          409,
          "skill_identity",
          "Keep an existing skill's stable key across all published versions.",
        );
      }
    } else {
      insist(pkg, 404, "package_not_found", "The package was not found.");
      if (r.action !== "set_listing") {
        const release = s.releases.find(
          (v) => v.id === r.releaseId && v.packageId === id,
        );
        insist(
          release,
          404,
          "release_not_found",
          "The release does not belong to this package.",
        );
        if (r.action === "set_recommended_release")
          insist(
            release.downloadable,
            409,
            "release_unavailable",
            "An unavailable release cannot be recommended.",
          );
        if (r.action === "set_release_availability" && !r.enabled && pkg.listed)
          insist(
            pkg.recommendedReleaseId !== release.id,
            409,
            "recommended_release",
            "Unlist this package or recommend another release before disabling its current recommendation.",
          );
      }
      if (r.action === "set_listing" && r.enabled)
        insist(
          s.releases.some(
            (v) => v.id === pkg.recommendedReleaseId && v.downloadable,
          ),
          409,
          "release_unavailable",
          "Choose an available recommended release before listing this package.",
        );
    }
  }
  async upload(
    id: string,
    publisherId: string,
    body: ReadableStream,
    length: number,
  ) {
    const original = this.original(
      await this.records.read(id),
      id,
      publisherId,
    );
    insist(
      original.request.action === "publish_release",
      409,
      "operation_action",
      "This operation has no package upload.",
    );
    insist(
      original.state !== "cancelled",
      409,
      "operation_cancelled",
      "This operation was cancelled.",
    );
    if (original.state === "completed" || original.state === "verified")
      return original;
    await this.artifacts.receive(original.request.manifest, body, length);
    return this.write(id, "verify", async (s) => {
      const operation = this.original(s, id, publisherId);
      insist(
        operation.state !== "cancelled",
        409,
        "operation_cancelled",
        "Upload completed after cancellation; no release was published.",
      );
      if (operation.state !== "prepared") return { operation, changes: [] };
      const next = {
        ...operation,
        state: "verified" as const,
        updatedAt: new Date().toISOString(),
      };
      return { operation: next, changes: [updateOperation(next)] };
    });
  }
  async commit(id: string, publisherId: string) {
    const original = this.original(
      await this.records.read(id),
      id,
      publisherId,
    );
    if (original.state === "completed") return original;
    insist(
      original.state !== "cancelled",
      409,
      "operation_cancelled",
      "This operation was cancelled.",
    );
    if (original.request.action === "publish_release") {
      insist(
        original.state === "verified",
        409,
        "artifact_missing",
        "Upload and verify the package before publishing.",
      );
      await this.artifacts.verify(original.request.manifest);
    }
    return this.write(id, "commit", async (s) => {
      const operation = this.original(s, id, publisherId);
      if (operation.state === "completed") return { operation, changes: [] };
      insist(
        operation.state !== "cancelled",
        409,
        "operation_cancelled",
        "This operation was cancelled.",
      );
      const request = operation.request;
      this.validateTarget(s, request);
      const now = new Date().toISOString();
      const changes: Mutation[] = [];
      const packageId =
        request.action === "publish_release"
          ? request.package.id
          : request.packageId;
      if (request.action === "publish_release") {
        const m = request.manifest;
        const pkg = request.package;
        changes.push({
          sql: "INSERT INTO releases(id,package_id,version,manifest,manifest_digest,artifact_key,artifact_digest,artifact_size,downloadable,published_at,publication,catalog_title,catalog_summary,catalog_category) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          values: [
            m.releaseId,
            pkg.id,
            m.version,
            JSON.stringify(m),
            await sha256(JSON.stringify(m)),
            this.artifacts.key(m),
            m.artifact.sha256,
            m.artifact.size,
            1,
            now,
            Math.max(0,...s.releases.map(release=>release.publication))+1,
            pkg.title, pkg.summary, pkg.category,
          ],
        });
        if (request.expectedGeneration === 0)
          changes.push({
            sql: "INSERT INTO packages(id,slug,title,summary,category,generation,listed,recommended_release_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
            values: [
              pkg.id,
              pkg.slug,
              pkg.title,
              pkg.summary,
              pkg.category,
              1,
              Number(request.listed),
              m.releaseId,
              now,
            ],
          });
        else
          changes.push({
            sql: "UPDATE packages SET slug=?,title=?,summary=?,category=?,generation=?,listed=?,recommended_release_id=?,updated_at=? WHERE id=?",
            values: [
              pkg.slug,
              pkg.title,
              pkg.summary,
              pkg.category,
              request.expectedGeneration + 1,
              Number(request.listed),
              m.releaseId,
              now,
              pkg.id,
            ],
          });
      } else {
        if (request.action === "set_listing")
          changes.push({
            sql: "UPDATE packages SET listed=? WHERE id=?",
            values: [Number(request.enabled), packageId],
          });
        if (request.action === "set_recommended_release")
          changes.push({
            sql: "UPDATE packages SET recommended_release_id=? WHERE id=?",
            values: [request.releaseId, packageId],
          });
        if (request.action === "set_release_availability")
          changes.push({
            sql: "UPDATE releases SET downloadable=? WHERE id=?",
            values: [Number(request.enabled), request.releaseId],
          });
        changes.push({
          sql: "UPDATE packages SET generation=?,updated_at=? WHERE id=?",
          values: [request.expectedGeneration + 1, now, packageId],
        });
      }
      const next: Operation = {
        ...operation,
        state: "completed",
        updatedAt: now,
        result: {
          packageId,
          ...(request.action === "publish_release"
            ? { releaseId: request.manifest.releaseId }
            : {}),
          generation: request.expectedGeneration + 1,
          catalogRevision: s.revision + 1,
        },
      };
      changes.push(updateOperation(next));
      return { operation: next, changes, publicChange: true };
    });
  }
  async cancel(id: string, publisherId: string) {
    return this.write(id, "cancel", async (s) => {
      const operation = this.original(s, id, publisherId);
      if (operation.state === "completed" || operation.state === "cancelled")
        return { operation, changes: [] };
      const next: Operation = {
        ...operation,
        state: "cancelled",
        updatedAt: new Date().toISOString(),
      };
      return { operation: next, changes: [updateOperation(next)] };
    });
  }
}
