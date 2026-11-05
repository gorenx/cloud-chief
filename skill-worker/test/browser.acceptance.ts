import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright";

const project = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const repository = path.resolve(project, "..");
const directory = path.join(
  project,
  "dist",
  "browser-check",
  crypto.randomUUID(),
);
const processes: ChildProcess[] = [];
let browser: Browser | undefined;
let observedPage: Page | undefined;
async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
async function configuration(name: string, value: unknown, secret?: string) {
  const dir = path.join(directory, name);
  await mkdir(dir, { recursive: true });
  const config = path.join(dir, "wrangler.json");
  await writeFile(config, JSON.stringify(value));
  if (secret)
    await writeFile(
      path.join(dir, ".dev.vars"),
      `BETTER_AUTH_SECRET=${secret}\n`,
      { mode: 0o600 },
    );
  return config;
}
function migrate(config: string, persist: string) {
  execFileSync(
    "pnpm",
    [
      "--filter",
      "skill-worker",
      "exec",
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "verification",
      "--local",
      "--config",
      config,
      "--persist-to",
      persist,
    ],
    { cwd: repository, stdio: "pipe" },
  );
}
async function start(config: string, persist: string, port: number) {
  const inspectorPort = await freePort();
  const child = spawn(
    "pnpm",
    [
      "--filter",
      "skill-worker",
      "exec",
      "wrangler",
      "dev",
      "--config",
      config,
      "--persist-to",
      persist,
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--inspector-port",
      String(inspectorPort),
      "--local",
    ],
    { cwd: repository, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  processes.push(child);
  let output = "";
  child.stdout?.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    output += chunk;
  });
  return () => output;
}
async function ready(origin: string, logs: () => string) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(origin + "/health")).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const errors = logs()
    .split("\n")
    .filter((line) => /ERROR|error/.test(line));
  throw Error(
    `Local verification service did not start: ${errors.slice(-5).join(" ")}`,
  );
}
try {
  const authPort = await freePort();
  const skillPort = await freePort();
  const authOrigin = `http://127.0.0.1:${authPort}`;
  const origin = `http://127.0.0.1:${skillPort}`;
  const authConfig = await configuration(
    "auth",
    {
      name: "skill-auth-check",
      main: path.join(repository, "auth-worker/src/index.ts"),
      compatibility_date: "2026-01-01",
      compatibility_flags: ["nodejs_compat"],
      vars: {
        BETTER_AUTH_URL: authOrigin,
        FRONTEND_URL: origin,
        TRUSTED_ORIGINS: origin,
        OAUTH_STRICT: "false",
      },
      assets: {
        directory: path.join(repository, "auth-worker/web/dist"),
        binding: "ASSETS",
        not_found_handling: "single-page-application",
        run_worker_first: true,
      },
      d1_databases: [
        {
          binding: "DB",
          database_name: "verification",
          database_id: "00000000-0000-0000-0000-000000000000",
          migrations_dir: path.join(repository, "auth-worker/migrations"),
        },
      ],
    },
    crypto.randomUUID(),
  );
  const authPersist = path.join(directory, "auth-state");
  migrate(authConfig, authPersist);
  const authLogs = await start(authConfig, authPersist, authPort);
  await ready(authOrigin, authLogs);
  const credentials = {
    name: "Skill verification publisher",
    email: `skill-${crypto.randomUUID()}@example.test`,
    password: crypto.randomUUID() + crypto.randomUUID(),
  };
  const signUp = await fetch(authOrigin + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: authOrigin },
    body: JSON.stringify(credentials),
  });
  assert.equal(
    signUp.status,
    200,
    "Local existing Auth service must create the isolated fixture account",
  );
  const account = (await signUp.json()) as {
    user: { id: string };
    token: string;
  };
  const skillConfig = await configuration("skill", {
    name: "skill-browser-check",
    main: path.join(project, "src/index.ts"),
    compatibility_date: "2026-01-01",
    vars: {
      AUTH_BASE_URL: authOrigin,
      AUTH_JWT_ISSUER: authOrigin,
      AUTH_JWT_AUDIENCE: authOrigin,
      AUTH_JWKS_URL: authOrigin + "/api/auth/jwks",
      PUBLISHER_SUBS: account.user.id,
      WEB_ORIGIN: origin,
    },
    assets: {
      directory: path.join(project, "web/dist"),
      binding: "ASSETS",
      not_found_handling: "single-page-application",
      run_worker_first: true,
    },
    d1_databases: [
      {
        binding: "DB",
        database_name: "verification",
        database_id: "00000000-0000-0000-0000-000000000000",
        migrations_dir: path.join(project, "migrations"),
      },
    ],
    r2_buckets: [{ binding: "BUCKET", bucket_name: "skill-verification" }],
  });
  const skillPersist = path.join(directory, "skill-state");
  migrate(skillConfig, skillPersist);
  const skillLogs = await start(skillConfig, skillPersist, skillPort);
  await ready(origin, skillLogs);
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  observedPage = page;
  async function capture(name: string, fullPage = true) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.screenshot({ path: path.join(directory, name), fullPage });
  }
  page.on("response", async (response) => {
    if (
      response.url().includes("/admin/auth/sign-in") &&
      response.status() !== 200
    ) {
      const problem = await response.json();
      console.error(
        "Management sign-in:",
        response.status(),
        problem.code,
        problem.message,
      );
    }
  });
  await page.goto(origin);
  await page.getByLabel("Email", { exact: true }).fill(credentials.email);
  await page.getByLabel("Password", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByRole("heading", { name: "Skill packages", exact: true })
    .waitFor();
  await page
    .getByRole("heading", { name: "Your catalog starts here" })
    .waitFor();
  await capture("empty-desktop.png");
  const fflate = await import(
    path.join(project, "web/node_modules/fflate/esm/browser.js")
  );
  const skill = new TextEncoder().encode(
    "---\nname: grounded-writing\ndescription: Draft from explicit facts and identify missing evidence.\n---\nRead the supplied evidence. Keep unsupported claims explicit.\n",
  );
  const zip = fflate.zipSync({ "grounded-writing/SKILL.md": skill });
  await page
    .getByRole("button", { name: "Publish package", exact: true })
    .click();
  // A tiny ZIP64 size sentinel without its required extra field used to loop.
  const end = Buffer.from(zip.subarray(zip.length - 22));
  const central = end.readUInt32LE(16);
  const zip64End = Buffer.alloc(56);
  zip64End.writeUInt32LE(0x06064b50, 0);
  zip64End.writeBigUInt64LE(44n, 4);
  zip64End.writeBigUInt64LE(1n, 24);
  zip64End.writeBigUInt64LE(1n, 32);
  zip64End.writeBigUInt64LE(BigInt(end.readUInt32LE(12)), 40);
  zip64End.writeBigUInt64LE(BigInt(central), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(zip.length - 22), 8);
  locator.writeUInt32LE(1, 16);
  const malformed = Buffer.concat([
    Buffer.from(zip.subarray(0, zip.length - 22)),
    zip64End,
    locator,
    end,
  ]);
  malformed.writeUInt32LE(0xffffffff, central + 20);
  await page.locator('input[type="file"]').setInputFiles({
    name: "malformed-zip64.zip",
    mimeType: "application/zip",
    buffer: malformed,
  });
  await page
    .getByText("invalid zip data", { exact: true })
    .waitFor({ timeout: 5000 });
  const secretArchive = fflate.zipSync({
    "grounded-writing/SKILL.md": skill,
    ".env.production": new TextEncoder().encode("PLACEHOLDER=fixture"),
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: "environment.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(secretArchive),
  });
  await page
    .getByText(
      "Remove repository metadata and environment files before publishing.",
      { exact: true },
    )
    .waitFor();
  await page.locator('input[type="file"]').setInputFiles({
    name: "grounded-writing.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(zip),
  });
  await page.getByText("1 skill · 1 file", { exact: true }).waitFor();
  await page
    .getByLabel("Package title", { exact: true })
    .fill("Grounded writing");
  await page
    .getByLabel("Package slug", { exact: true })
    .fill("grounded-writing");
  await page.getByLabel("Version", { exact: true }).fill("1.0.0");
  await page.getByLabel("License", { exact: true }).fill("MIT");
  await page
    .getByLabel("Minimum Impact version", { exact: true })
    .fill("0.3.0");
  await page
    .getByLabel("Summary", { exact: true })
    .fill("Write from explicit evidence and make missing facts visible.");
  await page
    .getByLabel("Runtime requirements", { exact: true })
    .fill("Instruction-only; no script runtime required.");
  await page
    .getByLabel("Release notes", { exact: true })
    .fill("First verified release for the local acceptance run.");
  await page.getByLabel("linux", { exact: true }).check();
  await page.getByLabel("List this package in the public catalog").check();
  await capture("prepare-desktop.png");
  await page.route(
    "**/admin/v1/skills/operations/*/commit",
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page
    .getByRole("button", { name: "Publish release", exact: true })
    .click();
  await page
    .getByText("Original operation retained", { exact: true })
    .waitFor();
  await capture("recovery-desktop.png");
  const secondTab = await page.context().newPage();
  await secondTab.goto(origin);
  await secondTab
    .getByText("Original operation retained", { exact: true })
    .waitFor();
  await secondTab.evaluate((publisher) => {
    const original = Object.keys(localStorage)
      .filter((key) => key.startsWith("skill-worker.publication-intent."))
      .map((key) => JSON.parse(localStorage.getItem(key)!))
      .find((value) => value.action === "publish_release");
    const queued = {
      operationId: "zz_secondary",
      action: "set_listing",
      packageId: original.package.id,
      expectedGeneration: 1,
      enabled: false,
    };
    localStorage.setItem(
      `skill-worker.publication-intent.${encodeURIComponent(publisher)}:${queued.operationId}`,
      JSON.stringify(queued),
    );
  }, account.user.id);
  await secondTab.close();
  await page.reload();
  await page
    .getByText("Original operation retained", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Check status", exact: true }).click();
  await page
    .getByText(
      "The original operation is complete. The published result has been retained.",
      { exact: true },
    )
    .waitFor();
  await page
    .getByRole("heading", { name: "Grounded writing", exact: true })
    .waitFor();
  await page.getByText("zz_secondary", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Cancel operation", exact: true })
    .click();
  await page
    .getByText("Operation cancelled. No new release was published.", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await page
      .getByText("Original operation retained", { exact: true })
      .count(),
    0,
  );
  await capture("package-desktop.png");
  const catalog = (await (
    await fetch(origin + "/v1/skills/packages")
  ).json()) as { items: { id: string; recommendedReleaseId: string }[] };
  assert.equal(catalog.items.length, 1);
  const pkg = catalog.items[0];
  const artifactPath = `/v1/skills/packages/${pkg.id}/releases/${pkg.recommendedReleaseId}/artifact`;
  assert.equal((await fetch(origin + artifactPath)).status, 401);
  const tokenResponse = await fetch(authOrigin + "/api/auth/token", {
    headers: { authorization: `Bearer ${account.token}` },
  });
  assert.equal(tokenResponse.status, 200);
  const jwt = (await tokenResponse.json()) as { token: string };
  const download = await fetch(origin + artifactPath, {
    headers: { authorization: `Bearer ${jwt.token}`, range: "bytes=0-3" },
  });
  assert.equal(download.status, 206);
  assert.equal((await download.arrayBuffer()).byteLength, 4);
  await page.getByRole("button", { name: "Operations", exact: true }).click();
  await page.getByText("completed", { exact: true }).waitFor();
  await capture("operations-desktop.png");
  await page.getByRole("button", { name: /Packages/ }).click();
  await page
    .getByRole("heading", { name: "Skill packages", exact: true })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("package-mobile.png", false);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    ),
    false,
    "Mobile page must not overflow horizontally",
  );
  await page
    .getByRole("button", { name: "Unlist package", exact: true })
    .click();
  await page.getByText("Package settings updated.", { exact: true }).waitFor();
  assert.equal(
    (
      await fetch(origin + artifactPath, {
        headers: { authorization: `Bearer ${jwt.token}` },
      })
    ).status,
    410,
  );
  await page.evaluate(() => {
    localStorage.setItem(
      "skill-worker.publication-intent.someone-else:unrelated",
      JSON.stringify({
        operationId: "unrelated",
        action: "set_listing",
        packageId: "writing",
        expectedGeneration: 1,
        enabled: false,
      }),
    );
  });
  await page.reload();
  await page
    .getByRole("heading", { name: "Skill packages", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Publish package", exact: true })
      .isEnabled(),
    true,
  );
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("heading", { name: "Sign in to publish" }).waitFor();
  assert.equal(
    (await page.request.get(origin + "/admin/v1/session")).status(),
    401,
  );
  assert.deepEqual(failures, []);
  console.log(
    "Browser acceptance passed: real local Auth login, secret-file exclusion, account-scoped and multi-tab recovery, ZIP publication, lost-reply reload recovery, anonymous browsing, authenticated range download, unlisting, logout and mobile layout.",
  );
  console.log(`Screenshots: ${directory}`);
} catch (error) {
  if (observedPage) {
    await observedPage.screenshot({
      path: path.join(directory, "failure.png"),
      fullPage: true,
    });
    console.error(await observedPage.locator("body").innerText());
  }
  throw error;
} finally {
  await browser?.close();
  for (const process of processes) {
    if (process.pid) {
      try {
        globalThis.process.kill(-process.pid, "SIGTERM");
      } catch {}
    }
  }
}
