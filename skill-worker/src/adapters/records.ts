import type {
  CatalogSnapshot,
  Operation,
  Release,
  SkillPackage,
  Snapshot,
} from "../contracts/skills";
import { Problem } from "../http/problems";

export type Mutation = { sql: string; values: unknown[] };
export interface SkillRecords {
  read(operationId?: string): Promise<Snapshot>;
  commit(
    snapshot: Snapshot,
    operationId: string,
    step: string,
    mutations: Mutation[],
    publicChange?: boolean,
  ): Promise<void>;
}
export class D1SkillRecords implements SkillRecords {
  constructor(private readonly db: D1Database) {}
  private catalogQueries() {
    return [
      this.db.prepare(
        "SELECT generation,revision FROM catalog_state WHERE id=1",
      ),
      this.db.prepare("SELECT * FROM packages ORDER BY id"),
      this.db.prepare("SELECT * FROM releases ORDER BY published_at DESC,id"),
    ];
  }
  async readCatalog(): Promise<CatalogSnapshot> {
    return this.decodeCatalog(await this.db.batch(this.catalogQueries()));
  }
  private decodeCatalog(rows: D1Result[]) {
    const state = rows[0].results[0] as {
      generation: number;
      revision: number;
    };
    return {
      ...state,
      packages: rows[1].results.map(
        (r: any): SkillPackage => ({
          id: r.id,
          slug: r.slug,
          title: r.title,
          summary: r.summary,
          category: r.category,
          generation: r.generation,
          listed: Boolean(r.listed),
          recommendedReleaseId: r.recommended_release_id,
          updatedAt: r.updated_at,
        }),
      ),
      releases: rows[2].results.map(
        (r: any): Release => ({
          id: r.id,
          packageId: r.package_id,
          version: r.version,
          manifest: JSON.parse(r.manifest),
          manifestDigest: r.manifest_digest,
          artifactKey: r.artifact_key,
          artifactDigest: r.artifact_digest,
          artifactSize: r.artifact_size,
          downloadable: Boolean(r.downloadable),
          publishedAt: r.published_at,
          publication:r.publication,
          catalogTitle:r.catalog_title, catalogSummary:r.catalog_summary, catalogCategory:r.catalog_category,
        }),
      ),
    };
  }
  async read(operationId?: string): Promise<Snapshot> {
    const operationsQuery =
      operationId === undefined
        ? this.db.prepare(
            "SELECT * FROM operations ORDER BY created_at DESC,id",
          )
        : this.db
            .prepare("SELECT * FROM operations WHERE id=?")
            .bind(operationId);
    const rows = await this.db.batch<Record<string, unknown>>([
      ...this.catalogQueries(),
      operationsQuery,
    ]);
    return {
      ...this.decodeCatalog(rows),
      operations: rows[3].results.map((row) => this.decodeOperation(row)),
    };
  }
  private decodeOperation(row: Record<string, unknown>): Operation {
    return {
      id: String(row.id),
      publisherId: String(row.publisher_id),
      fingerprint: String(row.fingerprint),
      request: JSON.parse(String(row.request)),
      state: row.state as Operation["state"],
      result: row.result ? JSON.parse(String(row.result)) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
  async findOperation(operationId: string): Promise<Operation | null> {
    const row = await this.db
      .prepare("SELECT * FROM operations WHERE id=?")
      .bind(operationId)
      .first<Record<string, unknown>>();
    return row ? this.decodeOperation(row) : null;
  }
  async commit(
    snapshot: Snapshot,
    operationId: string,
    step: string,
    mutations: Mutation[],
    publicChange = false,
  ): Promise<void> {
    try {
      await this.db.batch([
        this.db
          .prepare(
            "INSERT INTO catalog_commits(generation,operation_id,step) VALUES(?,?,?)",
          )
          .bind(snapshot.generation + 1, operationId, step),
        ...mutations.map((m) => this.db.prepare(m.sql).bind(...m.values)),
        this.db
          .prepare(
            "UPDATE catalog_state SET generation=?,revision=? WHERE id=1",
          )
          .bind(
            snapshot.generation + 1,
            snapshot.revision + (publicChange ? 1 : 0),
          ),
      ]);
    } catch (error) {
      // Only a superseded generation is a concurrency conflict; preserve other failures.
      const current = await this.db
        .prepare("SELECT generation FROM catalog_state WHERE id=1")
        .first<{ generation: number }>();
      if (current && current.generation !== snapshot.generation)
        throw new Problem(
          409,
          "catalog_conflict",
          "The catalog changed. Reconcile the operation before retrying.",
          true,
        );
      throw error;
    }
  }
}
export function updateOperation(operation: Operation): Mutation {
  return {
    sql: "UPDATE operations SET state=?,result=?,updated_at=? WHERE id=?",
    values: [
      operation.state,
      operation.result ? JSON.stringify(operation.result) : null,
      operation.updatedAt,
      operation.id,
    ],
  };
}
