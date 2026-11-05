import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { chromium } from "playwright";
import type { Browser, BrowserContext } from "playwright";
import { createLocalJWKSet, jwtVerify } from "jose";

const base = process.env.AUTH_BASE_URL || "http://localhost:8790";
const email = `auth-smoke-${Date.now()}-${randomBytes(4).toString("hex")}@example.com`;
let password = randomBytes(24).toString("base64url");
let cookie = "";
let userId: string | undefined;
let clientId: string | undefined;
let browser: Browser | undefined;
let context: BrowserContext | undefined;
type RequestOptions = Omit<RequestInit, "body" | "headers"> & {
  body?: unknown;
  authenticated?: boolean;
  headers?: Record<string, string>;
};
async function request(
  path: string | URL,
  {
    body,
    method,
    authenticated = true,
    headers = {},
    ...options
  }: RequestOptions = {},
) {
  let response: Response;
  for (let attempt = 0; ; attempt++) {
    response = await fetch(new URL(path, base), {
      ...options,
      redirect: "manual",
      method: method || (body === undefined ? "GET" : "POST"),
      headers: {
        Origin: base,
        ...(authenticated && cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      body:
        body === undefined
          ? undefined
          : typeof body === "string"
            ? body
            : JSON.stringify(body),
    });
    if (response.status !== 429 || attempt === 2) break;
    const seconds = Number(response.headers.get("x-retry-after"));
    assert(
      seconds > 0 && seconds <= 60,
      "Rate limiting must provide a bounded Retry-After",
    );
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000 + 100));
  }
  const cookies = response.headers.getSetCookie();
  const session = cookies.find((value) =>
    /^(?:__Secure-)?better-auth.session_token=/.test(value),
  );
  if (session) cookie = session.split(";")[0];
  return response;
}
async function json(
  path: string | URL,
  options: RequestOptions = {},
  status = 200,
) {
  const response = await request(path, options);
  const text = await response.text();
  assert.equal(response.status, status, `${path}: ${text.slice(0, 350)}`);
  return text ? JSON.parse(text) : null;
}
async function submitPage(
  path: string,
  fields: Record<string, string>,
): Promise<string> {
  browser ??= await chromium.launch({ channel: "chrome", headless: true });
  context ??= await browser.newContext({ locale: "en-US" });
  await context.clearCookies();
  if (cookie) {
    const separator = cookie.indexOf("=");
    await context.addCookies([
      {
        name: cookie.slice(0, separator),
        value: cookie.slice(separator + 1),
        url: base,
      },
    ]);
  }
  const page = await context.newPage();
  await page.route("http://localhost:9876/callback**", (route) =>
    route.fulfill({ status: 200, body: "OAuth callback fixture" }),
  );
  await page.goto(new URL(path, base).href);
  const loaded = page.url();
  for (const [name, value] of Object.entries(fields))
    await page.locator(`input[name="${name}"]`).fill(value);
  // Native Auth rate limits reject before committing; retry only after their explicit deadline.
  for (let attempt = 0; attempt < 3; attempt++) {
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().includes("/api/auth/") &&
        response.request().method() === "POST",
    );
    await page.locator('button[type="submit"]').click();
    const response = await responsePromise;
    if (response.status() !== 429) {
      assert.equal(response.status(), 200);
      break;
    }
    const seconds = Number(response.headers()["x-retry-after"]);
    assert(seconds > 0 && seconds <= 60);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000 + 100));
  }
  await page.waitForURL((url) => url.href !== loaded);
  const destination = page.url();
  const session = (await context.cookies()).find((value) =>
    /^(?:__Secure-)?better-auth.session_token$/.test(value.name),
  );
  if (session) cookie = `${session.name}=${session.value}`;
  await page.close();
  return destination;
}

try {
  assert.equal(await (await request("/health")).text(), "ok");
  assert.equal((await json("/api/session")).authenticated, false);
  await json("/api/protected/session", {}, 401);
  await json("/api/protected/jwt", {}, 401);
  await json(
    "/api/protected/jwt",
    { headers: { Authorization: "Bearer invalid" } },
    401,
  );
  const metadata = await json("/api/auth/.well-known/openid-configuration");
  assert.equal(metadata.issuer, `${base}/api/auth`);
  assert.equal(
    (await json("/.well-known/openid-configuration")).issuer,
    metadata.issuer,
  );
  assert.equal(
    (await json("/.well-known/oauth-authorization-server/api/auth")).issuer,
    metadata.issuer,
  );
  const preflight = await request("/api/auth/sign-in/email", {
    method: "OPTIONS",
    headers: {
      Origin: "http://localhost:5173",
      "access-control-request-method": "POST",
    },
  });
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "http://localhost:5173",
  );
  const untrusted = await request("/api/session", {
    headers: { Origin: "https://untrusted.example" },
  });
  assert.equal(untrusted.headers.get("access-control-allow-origin"), null);
  await json(
    "/api/auth/sign-in/email",
    {
      body: { email, password },
      headers: { Origin: "https://untrusted.example" },
    },
    403,
  );
  const signedUp = await json("/api/auth/sign-up/email", {
    body: { name: "Auth Smoke Test", email, password },
  });
  userId = signedUp.user.id;
  assert.ok(cookie);
  assert.ok((await json("/api/session")).authenticated);
  assert.equal((await json("/api/protected/session")).user.id, userId);
  assert.ok(
    (
      await json("/api/session", {
        authenticated: false,
        headers: { Authorization: `Bearer ${signedUp.token}` },
      })
    ).authenticated,
  );
  const { token } = await json("/api/auth/token");
  const jwks = await json("/api/auth/jwks");
  const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), {
    issuer: base,
    audience: base,
  });
  assert.equal(payload.sub, userId);
  assert.equal(
    (
      await json("/api/protected/jwt", {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).payload.sub,
    userId,
  );
  console.log(
    "PASS: signup, cookie/bearer sessions, JWT signature/JWKS, protected routes, discovery and CORS",
  );

  for (const next of ["//evil.example", "/\\evil.example", "/?a=1&b=2"]) {
    const destination = await submitPage(
      `/sign-in?${new URLSearchParams({ next })}`,
      { email, password },
    );
    assert.equal(new URL(destination, base).origin, base);
    if (next === "/?a=1&b=2")
      assert.equal(new URL(destination).search, "?a=1&b=2");
  }
  const unsafe = new URL(
    `/sign-in?${new URLSearchParams({ next: "/</script><script>alert(1)</script>" })}`,
    base,
  );
  const page = await context!.newPage();
  let dialogs = 0;
  page.on("dialog", async (dialog) => {
    dialogs++;
    await dialog.dismiss();
  });
  await page.goto(unsafe.href);
  await page.getByRole("heading", { name: "Welcome back" }).waitFor();
  assert.equal(dialogs, 0);
  await page.close();
  console.log(
    "PASS: React page rendering, redirect validation and query preservation",
  );
  const client = await json("/api/auth/oauth2/register", {
    body: {
      client_name: "Auth Smoke Client",
      redirect_uris: ["http://localhost:9876/callback"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "openid profile email offline_access",
    },
  });
  clientId = client.client_id;
  assert(clientId);
  await json("/api/auth/sign-out", { body: {} });
  assert.equal((await json("/api/session")).authenticated, false);
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL("/api/auth/oauth2/authorize", base);
  authorize.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: "http://localhost:9876/callback",
    response_type: "code",
    scope: "openid profile email offline_access",
    state: "smoke-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  const start = await request(authorize, {
    headers: { Accept: "text/html", "sec-fetch-mode": "navigate" },
  });
  assert.ok([200, 302].includes(start.status));
  const loginURL =
    start.status === 302
      ? start.headers.get("location")
      : ((await start.json()) as { url: string }).url;
  assert(loginURL);
  assert.equal(new URL(loginURL, base).pathname, "/sign-in");
  const consentURL = await submitPage(loginURL, { email, password });
  assert.equal(new URL(consentURL, base).pathname, "/consent");
  const callbackURL = new URL(await submitPage(consentURL, {}), base);
  assert.equal(callbackURL.origin, "http://localhost:9876");
  assert.equal(callbackURL.searchParams.get("state"), "smoke-state");
  const code = callbackURL.searchParams.get("code");
  assert.ok(code);
  const exchange = {
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: "http://localhost:9876/callback",
  };
  const tokens = await json("/api/auth/oauth2/token", {
    body: new URLSearchParams(exchange).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  assert.ok(tokens.access_token);
  assert.ok(tokens.refresh_token);
  assert.ok(tokens.id_token);
  const idClaims = await jwtVerify(
    tokens.id_token,
    createLocalJWKSet(await json("/api/auth/jwks")),
    { issuer: metadata.issuer, audience: clientId },
  );
  assert.equal(idClaims.payload.sub, userId);
  const info = await json("/api/auth/oauth2/userinfo", {
    authenticated: false,
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  assert.equal(info.email, email);
  await json(
    "/api/auth/oauth2/token",
    {
      body: new URLSearchParams(exchange).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    },
    401,
  );
  const refreshed = await json("/api/auth/oauth2/token", {
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: tokens.refresh_token,
    }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  assert.ok(refreshed.access_token);
  await json("/api/auth/oauth2/revoke", {
    body: new URLSearchParams({
      client_id: clientId,
      token: refreshed.refresh_token,
    }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  await json(
    "/api/auth/oauth2/token",
    {
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: refreshed.refresh_token,
      }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    },
    400,
  );
  if (process.env.AUTH_TEST_MAILBOX_URL) {
    assert(
      ["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname),
    );
    async function anotherGrantCode(): Promise<string> {
      const response = await request(authorize, {
        headers: { Accept: "text/html", "sec-fetch-mode": "navigate" },
      });
      assert([200, 302].includes(response.status));
      let destination =
        response.status === 302
          ? response.headers.get("location")!
          : ((await response.json()) as { url: string }).url;
      if (new URL(destination, base).pathname === "/sign-in")
        destination = await submitPage(destination, { email, password });
      if (new URL(destination, base).pathname === "/consent")
        destination = await submitPage(destination, {});
      const callback = new URL(destination, base);
      assert.equal(callback.origin, "http://localhost:9876");
      const code = callback.searchParams.get("code");
      assert(code);
      return code;
    }
    const grantCode = await anotherGrantCode();
    const activeGrant = await json("/api/auth/oauth2/token", {
      body: new URLSearchParams({ ...exchange, code: grantCode }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    const active = await json("/api/auth/oauth2/token", {
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: activeGrant.refresh_token,
      }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    assert(active.refresh_token);
    await json("/api/auth/request-password-reset", {
      body: { email, redirectTo: base + "/reset-password" },
    });
    let callback: string | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      const delivery = await fetch(
        process.env.AUTH_TEST_MAILBOX_URL +
          "?email=" +
          encodeURIComponent(email),
      );
      if (delivery.ok) {
        const mail = (await delivery.json()) as { text: string };
        callback = mail.text.split("\n").find((line) => line.startsWith(base));
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert(callback);
    const link = await request(callback);
    const resetToken = new URL(link.headers.get("location")!).searchParams.get(
      "token",
    );
    assert(resetToken);
    const replacement = randomBytes(24).toString("base64url");
    await json("/api/auth/reset-password", {
      body: { token: resetToken, newPassword: replacement },
    });
    password = replacement;
    await json(
      "/api/auth/oauth2/token",
      {
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: clientId,
          refresh_token: active.refresh_token,
        }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      },
      400,
    );
    assert.equal((await json("/api/session")).authenticated, false);
    await json("/api/auth/sign-in/email", { body: { email, password } });
    const recoveredCode = await anotherGrantCode();
    const freshGrant = await json("/api/auth/oauth2/token", {
      body: new URLSearchParams({
        ...exchange,
        code: recoveredCode,
      }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    const freshTokens = await json("/api/auth/oauth2/token", {
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: freshGrant.refresh_token,
      }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    await json("/api/auth/request-password-reset", {
      body: { email, redirectTo: base + "/reset-password" },
    });
    let nextCallback: string | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      const delivery = await fetch(
        process.env.AUTH_TEST_MAILBOX_URL +
          "?email=" +
          encodeURIComponent(email),
      );
      if (delivery.ok) {
        const mail = (await delivery.json()) as { text: string };
        const candidate = mail.text
          .split("\n")
          .find((line) => line.startsWith(base));
        if (candidate && candidate !== callback) {
          nextCallback = candidate;
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert(nextCallback);
    const secondLink = await request(nextCallback);
    const secondToken = new URL(
      secondLink.headers.get("location")!,
    ).searchParams.get("token");
    assert(secondToken);
    const secondPassword = randomBytes(24).toString("base64url");
    await json("/api/auth/reset-password", {
      body: { token: secondToken, newPassword: secondPassword },
    });
    password = secondPassword;
    await json(
      "/api/auth/oauth2/token",
      {
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: clientId,
          refresh_token: freshTokens.refresh_token,
        }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      },
      400,
    );
    await json("/api/auth/sign-in/email", { body: { email, password } });
    const changeCode = await anotherGrantCode();
    const changeGrant = await json("/api/auth/oauth2/token", {
      body: new URLSearchParams({ ...exchange, code: changeCode }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    const changedPassword = randomBytes(24).toString("base64url");
    const change = await json("/api/auth/change-password", {
      body: {
        currentPassword: password,
        newPassword: changedPassword,
        revokeOtherSessions: true,
      },
    });
    assert.equal(
      change.token,
      null,
      "Caller input must not create a replacement session",
    );
    password = changedPassword;
    assert.equal((await json("/api/session")).authenticated, false);
    await json(
      "/api/auth/oauth2/token",
      {
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: clientId,
          refresh_token: changeGrant.refresh_token,
        }).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      },
      400,
    );
    await json("/api/auth/sign-in/email", { body: { email, password } });
    console.log(
      "PASS: password recovery revokes OAuth refresh grants and sessions; new-password login succeeds",
    );
    console.log(
      "PASS: password changes revoke active refresh grants and force reauthentication even when replacement-session input is requested",
    );
  }
  await json("/api/auth/sign-out", { body: {} });
  await json("/api/protected/session", {}, 401);
  console.log(
    "PASS: OAuth PKCE login/consent pages, code exchange/replay denial, ID token, userinfo, refresh and revocation",
  );
} finally {
  await browser?.close();
  if (userId) {
    try {
      await json("/api/auth/sign-in/email", { body: { email, password } });
      if (clientId)
        await json("/api/auth/oauth2/delete-client", {
          body: { client_id: clientId },
        });
      await json("/api/auth/revoke-sessions", { body: {} });
      assert.equal((await json("/api/session")).authenticated, false);
      console.log(
        "PASS: test client deleted and all test user sessions revoked",
      );
    } catch (error) {
      console.error(
        "Test cleanup failed:",
        error instanceof Error ? error.message : String(error),
      );
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({ cleanup: { email, userId, clientId } }));
}
