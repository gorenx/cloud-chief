import { ZodError } from "zod";
import { useRef, useState } from "react";
import { Upload, ArrowRight, CheckCircle2 } from "lucide-react";
import {
  manifestSchema,
  type SkillPackage,
  type OperationRequest,
} from "../../src/contracts/skills";
import { preparePackage, type PreparedPackage } from "./prepare-package";
export function PublishForm({
  target,
  pending,
  onPublish,
}: {
  target?: SkillPackage;
  pending: boolean;
  onPublish: (request: OperationRequest, blob: Blob) => Promise<void>;
}) {
  const [prepared, setPrepared] = useState<PreparedPackage | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const [filename, setFilename] = useState("");
  const [title, setTitle] = useState(target?.title ?? "");
  const [slug, setSlug] = useState(target?.slug ?? "");
  const [summary, setSummary] = useState(target?.summary ?? "");
  const [category, setCategory] = useState(target?.category ?? "Writing");
  const [releaseVersion, setVersion] = useState("");
  const [license, setLicense] = useState("");
  const [runtime, setRuntime] = useState("");
  const [notes, setNotes] = useState("");
  const [listed, setListed] = useState(target?.listed ?? false);
  const [minVersion, setMinVersion] = useState("");
  const [platforms, setPlatforms] = useState<("darwin" | "linux" | "win32")[]>(
    [],
  );
  const generation = useRef(0);
  async function select(file: File) {
    const current = ++generation.current;
    setPreparing(true);
    setError("");
    setPrepared(null);
    setFilename(file.name);
    try {
      const value = await preparePackage(file);
      if (current === generation.current) setPrepared(value);
    } catch (e) {
      if (current === generation.current)
        setError(
          e instanceof ZodError
            ? (e.issues[0]?.message ?? "Check the release fields.")
            : (e as Error).message,
        );
    } finally {
      if (current === generation.current) setPreparing(false);
    }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!prepared || pending) return;
    setError("");
    try {
      const packageId = target?.id ?? crypto.randomUUID();
      const manifest = manifestSchema.parse({
        schemaVersion: 1,
        packageId,
        releaseId: crypto.randomUUID(),
        version: releaseVersion,
        license,
        notes,
        minImpactVersion: minVersion,
        platforms,
        runtime,
        skills: prepared.skills,
        files: prepared.files,
        artifact: prepared.artifact,
      });
      await onPublish(
        {
          operationId: crypto.randomUUID(),
          action: "publish_release",
          expectedGeneration: target?.generation ?? 0,
          package: { id: packageId, slug, title, summary, category },
          manifest,
          listed,
        },
        prepared.blob,
      );
    } catch (e) {
      setError(
        e instanceof ZodError
          ? (e.issues[0]?.message ?? "Check the release fields.")
          : (e as Error).message,
      );
    }
  }
  return (
    <form className="publish-form" onSubmit={submit}>
      <div className="section-heading">
        <h2>{target ? "Publish a new version" : "Publish a skill package"}</h2>
        <p>
          Prepare the archive, review its contents, then publish one immutable
          release.
        </p>
      </div>
      <label className="file-picker">
        <Upload size={22} />
        <span>
          <strong>
            {preparing
              ? "Preparing package…"
              : filename || "Choose a ZIP package"}
          </strong>
          <small>Up to 32 MiB · SKILL.md, scripts, references and assets</small>
        </span>
        <input
          type="file"
          accept=".zip,application/zip"
          disabled={pending || preparing}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void select(f);
          }}
        />
      </label>
      {prepared && (
        <div className="package-review">
          <CheckCircle2 size={17} />
          <div>
            <strong>
              {prepared.skills.length} skill
              {prepared.skills.length === 1 ? "" : "s"} ·{" "}
              {prepared.files.length}{" "}
              {prepared.files.length === 1 ? "file" : "files"}
            </strong>
            <p>{prepared.skills.map((s) => s.name).join(", ")}</p>
            <small>
              Archive paths are checked and normalized to ordinary files. Review
              scripts before publishing.
            </small>
            <details>
              <summary>Inspect package contents</summary>
              <ul>
                {prepared.files.map((f) => (
                  <li key={f.path}>
                    <code>{f.path}</code>
                    <span>{f.size.toLocaleString()} bytes</span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </div>
      )}
      <fieldset disabled={pending}>
        <div className="form-grid">
          <label>
            Package title
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
            />
          </label>
          <label>
            Package slug
            <input
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              placeholder="research-writing"
            />
          </label>
          <label>
            Version
            <input
              required
              value={releaseVersion}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="1.0.0"
            />
          </label>
          <label>
            Category
            <input
              required
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          </label>
          <label>
            License
            <input
              required
              value={license}
              onChange={(e) => setLicense(e.target.value)}
              placeholder="License supplied with the package"
            />
          </label>
          <label>
            Minimum Impact version
            <input
              required
              value={minVersion}
              onChange={(e) => setMinVersion(e.target.value)}
            />
          </label>
        </div>
        <div className="platforms">
          <span>Supported platforms</span>
          {(["darwin", "linux", "win32"] as const).map((platform) => (
            <label className="checkbox" key={platform}>
              <input
                type="checkbox"
                checked={platforms.includes(platform)}
                onChange={(e) =>
                  setPlatforms((current) =>
                    e.target.checked
                      ? [...current, platform]
                      : current.filter((v) => v !== platform),
                  )
                }
              />
              {platform}
            </label>
          ))}
        </div>
        <label>
          Summary
          <textarea
            required
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            rows={2}
          />
        </label>
        <label>
          Runtime requirements
          <textarea
            value={runtime}
            onChange={(e) => setRuntime(e.target.value)}
            placeholder="Required interpreter, dependencies and supported environment"
            rows={2}
          />
        </label>
        <label>
          Release notes
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
          />
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={listed}
            onChange={(e) => setListed(e.target.checked)}
          />
          List this package in the public catalog
        </label>
        <p className="muted">
          The published archive cannot be overwritten. The previous installed
          versions remain unchanged.
        </p>
      </fieldset>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button
        className="primary"
        disabled={!prepared || preparing || pending}
        type="submit"
      >
        {pending ? "Publishing…" : "Publish release"}
        <ArrowRight size={17} />
      </button>
    </form>
  );
}
