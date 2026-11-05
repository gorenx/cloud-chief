import { unzipSync, zipSync } from "fflate";
import { parseDocument } from "yaml";
import { logicalPath, policy, type Manifest } from "../../src/contracts/skills";
async function hash(bytes: Uint8Array) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer),
    ),
  )
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}
self.onmessage = async (event: MessageEvent<{ bytes: ArrayBuffer }>) => {
  try {
    const input = new Uint8Array(event.data.bytes);
    if (input.length > policy.artifactBytes)
      throw Error("Choose a ZIP package no larger than 32 MiB.");
    const names = new Set<string>();
    let expanded = 0;
    const files = unzipSync(input, {
      filter: (entry) => {
        if (entry.name.endsWith("/")) return false;
        logicalPath.parse(entry.name);
        if (names.has(entry.name))
          throw Error("The ZIP contains duplicate file paths.");
        names.add(entry.name);
        expanded += entry.originalSize;
        if (
          names.size > policy.fileCount ||
          expanded > policy.expandedBytes ||
          entry.originalSize > policy.fileBytes
        )
          throw Error(
            "This package exceeds the declared file or expanded-size limit.",
          );
        if (
          entry.name
            .split("/")
            .some(
              (s) =>
                s === ".git" ||
                s === ".env" ||
                s.startsWith(".env.") ||
                s === ".dev.vars" ||
                s.startsWith(".dev.vars."),
            )
        )
          throw Error(
            "Remove repository metadata and environment files before publishing.",
          );
        return true;
      },
    });
    if (Object.keys(files).length !== names.size)
      throw Error("The ZIP contains unsupported file names.");
    const entries: Manifest["files"] = [];
    const skills: Manifest["skills"] = [];
    let actualExpanded = 0;
    for (const [path, bytes] of Object.entries(files)) {
      actualExpanded += bytes.length;
      if (
        bytes.length > policy.fileBytes ||
        actualExpanded > policy.expandedBytes
      )
        throw Error("The inflated package exceeds its file-size limits.");
      entries.push({ path, size: bytes.length, sha256: await hash(bytes) });
      if (path.split("/").at(-1) === "SKILL.md") {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
        if (!match)
          throw Error(
            `${path}: add YAML frontmatter with name and description.`,
          );
        const doc = parseDocument(match[1], { uniqueKeys: true });
        if (doc.errors.length) throw Error(`${path}: ${doc.errors[0].message}`);
        const fields = doc.toJS({ maxAliasCount: 20 }) as Record<
          string,
          unknown
        >;
        if (
          typeof fields?.name !== "string" ||
          typeof fields.description !== "string"
        )
          throw Error(`${path}: name and description are required.`);
        skills.push({
          key:
            typeof (fields.metadata as Record<string, unknown> | undefined)?.[
              "impact-skill-key"
            ] === "string"
              ? String(
                  (fields.metadata as Record<string, unknown>)[
                    "impact-skill-key"
                  ],
                )
              : fields.name,
          name: fields.name,
          description: fields.description,
          entry: path,
        });
      }
    }
    if (!skills.length)
      throw Error("The ZIP must contain at least one SKILL.md.");
    // Normalize the authoring archive into ordinary files; no ZIP link attributes survive.
    const archive = zipSync(files, { level: 6, mtime: new Date(1980, 0, 1) });
    if (archive.length > policy.artifactBytes)
      throw Error("The prepared package exceeds the upload limit.");
    self.postMessage({
      ok: true,
      blob: new Blob([new Uint8Array(archive).buffer], {
        type: "application/zip",
      }),
      files: entries,
      skills,
      artifact: {
        sha256: await hash(archive),
        size: archive.length,
        mediaType: "application/zip",
      },
    });
  } catch (error) {
    self.postMessage({
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "The package could not be prepared.",
    });
  }
};
