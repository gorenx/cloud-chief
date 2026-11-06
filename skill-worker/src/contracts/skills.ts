import { z } from "zod";
import { valid, parse as parseVersion } from "semver";

export const policy = {
  artifactBytes: 32 * 1024 * 1024,
  expandedBytes: 128 * 1024 * 1024,
  fileBytes: 16 * 1024 * 1024,
  fileCount: 512,
  jsonBytes: 1024 * 1024,
  pageSize: 30,
  pageMaximum: 100,
  sessionSeconds: 24 * 60 * 60,
} as const;
export const publisherHeader = "x-publisher-subject";
export const ids = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const version = z
  .string()
  .max(80)
  .refine((value) => valid(value) !== null, "Use a semantic version")
  .transform((value) => {
    const parsed = parseVersion(value)!;
    return `${parsed.version}${parsed.build.length ? `+${parsed.build.join(".")}` : ""}`;
  });
export const logicalPath = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (path) =>
      !/[\\\x00-\x1f:]/.test(path) &&
      !path.startsWith("/") &&
      path
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."),
    "Use a confined relative file path",
  );
const skill = z
  .object({
    key: ids,
    name: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .max(64),
    description: z.string().trim().min(1).max(1024),
    entry: logicalPath,
  })
  .strict();
export const manifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    packageId: ids,
    releaseId: ids,
    version,
    license: z.string().trim().min(1).max(500),
    notes: z.string().max(16000),
    minImpactVersion: version,
    platforms: z
      .array(z.enum(["darwin", "linux", "win32"]))
      .min(1, "Choose at least one supported platform")
      .max(3),
    runtime: z.string().max(2000),
    skills: z.array(skill).min(1).max(128),
    files: z
      .array(
        z
          .object({
            path: logicalPath,
            size: z.number().int().nonnegative().max(policy.fileBytes),
            sha256: digest,
          })
          .strict(),
      )
      .min(1)
      .max(policy.fileCount),
    artifact: z
      .object({
        sha256: digest,
        size: z.number().int().positive().max(policy.artifactBytes),
        mediaType: z.literal("application/zip"),
      })
      .strict(),
  })
  .strict()
  .superRefine((m, ctx) => {
    const paths = m.files.map((f) => f.path);
    const duplicates = (values: string[]) =>
      new Set(values).size !== values.length;
    if (
      duplicates(paths) ||
      duplicates(m.skills.map((s) => s.key)) ||
      duplicates(m.skills.map((s) => s.name))
    )
      ctx.addIssue({
        code: "custom",
        message: "File paths, skill keys and skill names must be unique",
      });
    if (m.files.reduce((n, f) => n + f.size, 0) > policy.expandedBytes)
      ctx.addIssue({
        code: "custom",
        message: "Expanded package is too large",
      });
    if (
      m.skills.some(
        (s) =>
          !paths.includes(s.entry) || s.entry.split("/").at(-1) !== "SKILL.md",
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "Every skill must reference a declared SKILL.md",
      });
  });
export const packageSchema = z
  .object({
    id: ids,
    slug: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .max(80),
    title: z.string().trim().min(1).max(160),
    summary: z.string().trim().min(1).max(2000),
    category: z.string().trim().min(1).max(80),
  })
  .strict();
const common = {
  operationId: ids,
  expectedGeneration: z.number().int().nonnegative(),
};
export const operationSchema = z
  .discriminatedUnion("action", [
    z
      .object({
        ...common,
        action: z.literal("publish_release"),
        package: packageSchema,
        manifest: manifestSchema,
        listed: z.boolean(),
      })
      .strict(),
    z
      .object({
        ...common,
        action: z.literal("set_listing"),
        packageId: ids,
        enabled: z.boolean(),
      })
      .strict(),
    z
      .object({
        ...common,
        action: z.literal("set_recommended_release"),
        packageId: ids,
        releaseId: ids,
      })
      .strict(),
    z
      .object({
        ...common,
        action: z.literal("set_release_availability"),
        packageId: ids,
        releaseId: ids,
        enabled: z.boolean(),
      })
      .strict(),
  ])
  .superRefine((r, ctx) => {
    if (r.action === "publish_release" && r.package.id !== r.manifest.packageId)
      ctx.addIssue({
        code: "custom",
        message: "Package and manifest identities must match",
      });
  });
export type Manifest = z.infer<typeof manifestSchema>;
export type OperationRequest = z.infer<typeof operationSchema>;
export type SkillPackage = z.infer<typeof packageSchema> & {
  generation: number;
  listed: boolean;
  recommendedReleaseId: string | null;
  updatedAt: string;
};
export type Release = {
  publication: number;
  catalogTitle: string;
  catalogSummary: string;
  catalogCategory: string;
  id: string;
  packageId: string;
  version: string;
  manifest: Manifest;
  manifestDigest: string;
  artifactKey: string;
  artifactDigest: string;
  artifactSize: number;
  downloadable: boolean;
  publishedAt: string;
};
export type Operation = {
  id: string;
  publisherId: string;
  fingerprint: string;
  request: OperationRequest;
  state: "prepared" | "verified" | "completed" | "cancelled";
  result: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
};
export type Snapshot = {
  generation: number;
  revision: number;
  packages: SkillPackage[];
  releases: Release[];
  operations: Operation[];
};
export type CatalogPage = {
  items: SkillPackage[];
  catalogRevision: number;
  nextCursor: string | null;
};

export type CatalogSnapshot = Pick<
  Snapshot,
  "revision" | "packages" | "releases"
>;
