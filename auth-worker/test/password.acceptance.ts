import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createServer as createMailServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";

const project = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const directory = path.join(
  project,
  "dist",
  "password-check",
  crypto.randomUUID(),
);
await mkdir(directory, { recursive: true });
async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const config = path.join(directory, "wrangler.json");
const persist = path.join(directory, "state");
const deliveries: { text: string; to: string[]; from: string }[] = [];
const mailServer = createMailServer(async (request, response) => {
  if (request.method === "GET" && request.url?.startsWith("/latest?")) {
    const recipient = new URL(
      request.url,
      "http://fixture.test",
    ).searchParams.get("email");
    const delivery = [...deliveries]
      .reverse()
      .find((item) => item.to.includes(recipient ?? ""));
    response
      .writeHead(delivery ? 200 : 404, { "content-type": "application/json" })
      .end(JSON.stringify(delivery ?? {}));
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  if (
    request.url !== "/emails" ||
    request.headers.authorization !== "Bearer local-mail-fixture"
  ) {
    response.writeHead(401).end();
    return;
  }
  assert.match(
    String(request.headers["idempotency-key"]),
    /^password-reset\/[a-f0-9]{64}$/,
  );
  deliveries.push(JSON.parse(body));
  response
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ id: crypto.randomUUID() }));
});
await new Promise<void>((resolve) =>
  mailServer.listen(0, "127.0.0.1", resolve),
);
const mailOrigin = `http://127.0.0.1:${(mailServer.address() as { port: number }).port}`;
await writeFile(
  config,
  JSON.stringify({
    name: "auth-password-check",
    main: path.join(project, "test/fixtures/fault-worker.ts"),
    compatibility_date: "2026-01-01",
    compatibility_flags: ["nodejs_compat"],
    vars: {
      BETTER_AUTH_URL: origin,
      FRONTEND_URL: "http://localhost:5173",
      TRUSTED_ORIGINS: "http://localhost:5173",
      OAUTH_STRICT: "false",
      MAIL_FROM: "Impact <no-reply@mail.example.test>",
      RESEND_API_URL: mailOrigin + "/emails",
      RESEND_API_KEY: "local-mail-fixture",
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
  }),
);
await writeFile(
  path.join(directory, ".dev.vars"),
  `BETTER_AUTH_SECRET=${crypto.randomUUID()}\n`,
  { mode: 0o600 },
);
let worker: ChildProcess | undefined;
let browser: Browser | undefined;
let loginProbe = 1;
async function signIn(email: string, password: string) {
  return fetch(origin + "/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
      "cf-connecting-ip": `192.0.2.${loginProbe++}`,
    },
    body: JSON.stringify({ email, password }),
  });
}
async function startWorker() {
  const inspectorPort = await freePort();
  worker = spawn(
    "pnpm",
    [
      "exec",
      "wrangler",
      "dev",
      "--local",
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
    ],
    { cwd: project, detached: true, stdio: "ignore" },
  );
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if (
        (await fetch(origin + "/health", { signal: AbortSignal.timeout(1000) }))
          .ok
      ) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert(ready, "The isolated Auth Worker must start");
}
async function stopWorker() {
  if (!worker?.pid) return;
  const stopped = new Promise<void>((resolve) =>
    worker!.once("close", () => resolve()),
  );
  process.kill(-worker.pid, "SIGTERM");
  await stopped;
  worker = undefined;
}
try {
  execFileSync(
    "pnpm",
    [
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
    { cwd: project, stdio: "pipe" },
  );
  await startWorker();
  const email = `password-${crypto.randomUUID()}@example.test`;
  const original = crypto.randomUUID();
  const replacement = crypto.randomUUID();
  const third = crypto.randomUUID();
  const signup = await fetch(origin + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({
      name: "Password verification",
      email,
      password: original,
    }),
  });
  assert.equal(signup.status, 200);
  const secondSession = (await (await signIn(email, original)).json()) as {
    token: string;
  };
  async function sessionValid(token: string) {
    const response = await fetch(origin + "/api/session", {
      headers: { authorization: `Bearer ${token}` },
    });
    return ((await response.json()) as { authenticated: boolean })
      .authenticated;
  }
  for (const operation of [
    "change-password",
    "reset-password",
    "reset-password-new-credential",
  ]) {
    for (const fault of ["before", "partial", "reply"]) {
      const fixtureEmail = `atomic-${crypto.randomUUID()}@example.test`;
      const previous = crypto.randomUUID();
      const changed = crypto.randomUUID();
      const headers = {
        "content-type": "application/json",
        origin,
        "cf-connecting-ip": `192.0.2.${loginProbe++}`,
      };
      const created = await fetch(origin + "/api/auth/sign-up/email", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Atomic credential fixture",
          email: fixtureEmail,
          password: previous,
        }),
      });
      assert.equal(created.status, 200);
      const initial = (await created.json()) as { token: string };
      let body: Record<string, unknown> = {
        currentPassword: previous,
        newPassword: changed,
        revokeOtherSessions: true,
      };
      if (operation === "reset-password-new-credential") {
        execFileSync(
          "pnpm",
          [
            "exec",
            "wrangler",
            "d1",
            "execute",
            "verification",
            "--local",
            "--config",
            config,
            "--persist-to",
            persist,
            "--command",
            `DELETE FROM account WHERE userId IN (SELECT id FROM user WHERE email='${fixtureEmail}')`,
          ],
          { cwd: project, stdio: "pipe" },
        );
      }
      if (operation.startsWith("reset-password")) {
        const count = deliveries.length;
        assert.equal(
          (
            await fetch(origin + "/api/auth/request-password-reset", {
              method: "POST",
              headers,
              body: JSON.stringify({
                email: fixtureEmail,
                redirectTo: origin + "/reset-password",
              }),
            })
          ).status,
          200,
        );
        for (
          let attempts = 0;
          deliveries.length === count && attempts < 100;
          attempts++
        )
          await new Promise((resolve) => setTimeout(resolve, 50));
        const delivery = deliveries.find((item) =>
          item.to.includes(fixtureEmail),
        );
        assert(delivery);
        const url = delivery.text
          .split("\n")
          .find((line) => line.startsWith(origin));
        assert(url);
        const reset = await fetch(url, { redirect: "manual" });
        const target = new URL(reset.headers.get("location")!, origin);
        assert(target.searchParams.get("token"));
        body = {
          token: target.searchParams.get("token"),
          newPassword: changed,
        };
      }
      const result = await fetch(
        origin +
          "/api/auth/" +
          (operation.startsWith("reset-password")
            ? "reset-password"
            : operation),
        {
          method: "POST",
          headers: {
            ...headers,
            authorization: `Bearer ${initial.token}`,
            "x-fixture-fault": fault,
          },
          body: JSON.stringify(body),
        },
      );
      assert.equal(
        result.status,
        500,
        `${operation}/${fault} must report an unconfirmed commit`,
      );
      const committed = fault === "reply";
      assert.equal(
        (await signIn(fixtureEmail, previous)).status,
        committed || operation === "reset-password-new-credential" ? 401 : 200,
        `${operation}/${fault}: previous credential follows the atomic result`,
      );
      assert.equal(
        (await signIn(fixtureEmail, changed)).status,
        committed ? 200 : 401,
        `${operation}/${fault}: replacement credential follows the atomic result`,
      );
      assert.equal(
        await sessionValid(initial.token),
        !committed,
        `${operation}/${fault}: sessions follow the same atomic result`,
      );
    }
  }
  // Reject oversized bodies and invalid collections before native schema expansion.
  const oversized = await fetch(origin + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({
      name: "Bounded fixture",
      email: "large@example.test",
      password: "x".repeat(2 * 1024 * 1024),
    }),
  });
  assert.equal(oversized.status, 413);
  const complex = await fetch(origin + "/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ redirect_uris: Array(1024).fill("invalid") }),
  });
  assert.equal(complex.status, 400);
  const rejection = await complex.text();
  assert(
    rejection.length < 1024,
    "Collection rejection must not expand into thousands of validation errors",
  );
  assert(rejection.includes("TOO_MANY_ENTRIES"));
  deliveries.length = 0;
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/change-password");
  await page.waitForURL("**/sign-in?next=*");
  assert.equal(new URL(page.url()).pathname, "/sign-in");
  assert.equal(
    new URL(page.url()).searchParams.get("next"),
    "/change-password",
  );
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(original);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(origin + "/change-password");
  await page.getByRole("heading", { name: "Change password" }).waitFor();
  await page.screenshot({
    path: path.join(directory, "desktop.png"),
    fullPage: true,
  });
  const current = page.locator('input[name="currentPassword"]');
  const next = page.locator('input[name="newPassword"]');
  const confirmation = page.locator('input[name="confirmation"]');
  const message = page.locator("#password-message");
  const submit = page.locator('button[type="submit"]');
  await current.fill("incorrect-password");
  await next.fill(replacement);
  await confirmation.fill(replacement);
  await submit.click();
  await page
    .getByText("The current password is incorrect. Check it and try again.")
    .waitFor();
  assert.equal(await next.inputValue(), replacement);
  assert.equal((await signIn(email, original)).status, 200);
  await current.fill(original);
  await confirmation.fill("mismatched-password");
  await submit.click();
  assert.equal(
    await confirmation.evaluate(
      (input) => (input as HTMLInputElement).validity.customError,
    ),
    true,
  );
  await confirmation.fill(replacement);
  assert.equal(
    await page.locator('input[name="revokeOtherSessions"]').count(),
    0,
  );
  await submit.click();
  await page
    .getByText(
      "Your password has been changed. Sign in again with your new password.",
    )
    .waitFor();
  await page.waitForURL("**/sign-in?reason=password-changed");
  assert.equal(await page.locator('input[name="password"]').inputValue(), "");
  assert.equal(
    await context
      .cookies()
      .then((cookies) =>
        cookies.some((cookie) => cookie.name.includes("session_token")),
      ),
    false,
  );
  assert.equal((await signIn(email, original)).status, 401);
  assert.equal((await signIn(email, replacement)).status, 200);
  const revoked = await fetch(origin + "/api/session", {
    headers: { authorization: `Bearer ${secondSession.token}` },
  });
  assert.equal(
    ((await revoked.json()) as { authenticated: boolean }).authenticated,
    false,
  );
  await page.goto(origin + "/change-password");
  await page.waitForURL("**/sign-in?next=*");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(replacement);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(origin + "/change-password");
  await page.getByRole("heading", { name: "Change password" }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    ),
    false,
  );
  await page.screenshot({
    path: path.join(directory, "mobile.png"),
    fullPage: true,
  });
  await page.route(
    "**/api/auth/change-password",
    async (route) => {
      const committed = await route.fetch();
      assert.equal(committed.status(), 200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await current.fill(replacement);
  await next.fill(third);
  await confirmation.fill(third);
  await submit.click();
  await page
    .getByText(
      "The result could not be confirmed. Sign in with your new password to check before trying another change.",
    )
    .waitFor();
  assert.equal(await submit.isDisabled(), true);
  assert.equal(await next.inputValue(), third);
  assert.equal((await signIn(email, third)).status, 200);
  assert.equal((await signIn(email, replacement)).status, 401);
  assert.equal(errors.length, 0);
  const chineseContext = await browser.newContext({
    locale: "zh-CN",
    storageState: await context.storageState(),
  });
  const chinese = await chineseContext.newPage();
  await chinese.goto(origin + "/change-password");
  await chinese.waitForURL("**/sign-in?next=*");
  await chinese.locator('input[name="email"]').fill(email);
  await chinese.locator('input[name="password"]').fill(third);
  await chinese.locator('button[type="submit"]').click();
  await chinese.waitForURL(origin + "/change-password");
  await chinese.getByRole("heading", { name: "修改密码" }).waitFor();
  const recoveryContext = await browser.newContext({
    locale: "en-US",
    viewport: { width: 390, height: 844 },
  });
  const recovery = await recoveryContext.newPage();
  await recoveryContext.setExtraHTTPHeaders({
    "cf-connecting-ip": "198.51.100.20",
  });
  await recovery.goto(origin + "/sign-in");
  await recovery.getByRole("link", { name: "Forgot password?" }).click();
  await recovery
    .getByRole("heading", { name: "Reset your password" })
    .waitFor();
  await recovery.screenshot({
    path: path.join(directory, "recovery-mobile.png"),
    fullPage: true,
  });
  assert.equal(
    await recovery.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await recovery
    .getByLabel("Email", { exact: true })
    .fill("unknown@example.test");
  await recovery.getByRole("button", { name: "Send reset link" }).click();
  await recovery
    .getByText(
      "If an account exists for this email, a reset link will be sent. Check your inbox and spam folder.",
    )
    .waitFor();
  assert.equal(deliveries.length, 0);
  async function requestRecovery() {
    const count = deliveries.length;
    await recovery.goto(origin + "/forgot-password");
    await recovery.getByLabel("Email", { exact: true }).fill(email);
    await recovery.getByRole("button", { name: "Send reset link" }).click();
    await recovery
      .getByText(
        "If an account exists for this email, a reset link will be sent. Check your inbox and spam folder.",
      )
      .waitFor();
    for (
      let attempt = 0;
      attempt < 100 && deliveries.length === count;
      attempt++
    )
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
      deliveries.length,
      count + 1,
      "The reset email must reach the controlled provider",
    );
    const delivery = deliveries.at(-1)!;
    assert.equal(delivery.to[0], email);
    const resetURL = delivery.text
      .split("\n")
      .find((line) => line.startsWith(origin));
    assert(resetURL, "The email must contain the framework recovery link");
    return resetURL;
  }
  const resetSession = (await (await signIn(email, third)).json()) as {
    token: string;
  };
  const resetURL = await requestRecovery();
  await recovery.goto(resetURL);
  await recovery
    .getByText("Choose a new password. You do not need your old password.")
    .waitFor();
  assert.equal(
    new URL(recovery.url()).search,
    "",
    "The address must not retain the reset token",
  );
  const fourth = crypto.randomUUID();
  await recovery.getByLabel("New password", { exact: true }).fill(fourth);
  await recovery
    .getByLabel("Confirm new password", { exact: true })
    .fill(fourth);
  await recovery.screenshot({
    path: path.join(directory, "reset-mobile.png"),
    fullPage: true,
  });
  await recovery.getByRole("button", { name: "Save new password" }).click();
  await recovery
    .getByText("Your password has been reset. Sign in with your new password.")
    .waitFor();
  await recovery.waitForURL("**/sign-in?reason=password-reset");
  assert.equal((await signIn(email, third)).status, 401);
  assert.equal((await signIn(email, fourth)).status, 200);
  const resetRevoked = await fetch(origin + "/api/session", {
    headers: { authorization: `Bearer ${resetSession.token}` },
  });
  assert.equal(
    ((await resetRevoked.json()) as { authenticated: boolean }).authenticated,
    false,
  );
  await recovery.goto(resetURL);
  await recovery
    .getByText("This reset link is invalid or has expired. Request a new link.")
    .waitFor();
  const expiredURL = await requestRecovery();
  execFileSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "execute",
      "verification",
      "--local",
      "--config",
      config,
      "--persist-to",
      persist,
      "--command",
      "UPDATE verification SET expiresAt=0 WHERE identifier LIKE 'reset-password:%'",
    ],
    { cwd: project, stdio: "pipe" },
  );
  await recovery.goto(expiredURL);
  await recovery
    .getByText("This reset link is invalid or has expired. Request a new link.")
    .waitFor();
  const rateLimited = await recovery.request.post(
    origin + "/api/auth/request-password-reset",
    {
      headers: { origin, "cf-connecting-ip": "198.51.100.20" },
      data: { email, redirectTo: origin + "/reset-password" },
    },
  );
  assert.equal(
    rateLimited.status(),
    429,
    "Repeated reset requests must be limited by the existing Auth framework",
  );
  await stopWorker();
  await startWorker();
  const retainedLimit = await recovery.request.post(
    origin + "/api/auth/request-password-reset",
    {
      headers: { origin, "cf-connecting-ip": "198.51.100.20" },
      data: { email, redirectTo: origin + "/reset-password" },
    },
  );
  assert.equal(
    retainedLimit.status(),
    429,
    "The recovery limit must survive a Worker restart through shared D1 counters",
  );
  const responseHeaders = await fetch(origin + "/sign-in");
  assert.equal(responseHeaders.headers.get("x-frame-options"), "DENY");
  assert.match(
    responseHeaders.headers.get("content-security-policy") ?? "",
    /frame-ancestors 'none'/,
  );
  assert.equal(
    (await fetch(origin + "/api/session")).headers.get("cache-control"),
    "no-store",
  );
  let regression = "";
  let regressionErrors = "";
  const protocol = spawn("pnpm", ["exec", "tsx", "scripts/smoke.ts"], {
    cwd: project,
    env: {
      ...process.env,
      AUTH_BASE_URL: origin,
      AUTH_TEST_MAILBOX_URL: mailOrigin + "/latest",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  protocol.stdout.on("data", (chunk) => {
    regression += chunk;
  });
  protocol.stderr.on("data", (chunk) => {
    regressionErrors += chunk;
  });
  const protocolExit = await new Promise<number | null>((resolve) =>
    protocol.once("close", resolve),
  );
  assert.equal(protocolExit, 0, regressionErrors + regression);
  assert(
    regression.includes("PASS: OAuth PKCE") &&
      regression.includes(
        "PASS: password recovery revokes OAuth refresh grants",
      ),
    "Existing authentication flows must pass",
  );
  console.log(
    "Password acceptance passed: atomic rollback before and during credential/revocation writes, lost storage replies, passwordless credential insertion, bounded bodies and collections, mandatory reauthentication, signed-in changes, recovery email delivery, persistent rate limits after restart, frame protection, anonymous account privacy, reset without old password, single-use and expired links, session revocation, lost committed reply, localization, mobile layout and existing OAuth regression.",
  );
  console.log(`Screenshots: ${directory}`);
} finally {
  await browser?.close();
  await new Promise<void>((resolve) => mailServer.close(() => resolve()));
  if (worker?.pid) {
    try {
      process.kill(-worker.pid, "SIGTERM");
    } catch {}
  }
}
