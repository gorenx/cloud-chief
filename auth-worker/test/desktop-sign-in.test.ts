import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalJWKSet, jwtVerify, SignJWT } from "jose";
import { getPlatformProxy, unstable_splitSqlQuery } from "wrangler";
import { creationDesktop } from "../contracts/creation-desktop";
import { createApp } from "../src/app";
import type { Env } from "../src/types";

test("Google browser authorization exchanges once for an independent desktop session and audience", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "creation-auth-"));
  const configPath = join(directory, "wrangler.json");
  await writeFile(
    configPath,
    JSON.stringify({
      name: "desktop-auth-check",
      compatibility_date: "2026-01-01",
      d1_databases: [
        {
          binding: "DB",
          database_name: "verification",
          database_id: randomUUID(),
        },
      ],
    }),
  );
  const platform = await getPlatformProxy<Env>({ configPath, persist: false });
  t.after(async () => {
    await platform.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  for (const filename of (await readdir("migrations")).sort()) {
    const statements = unstable_splitSqlQuery(
      await readFile(join("migrations", filename), "utf8"),
    );
    for (const sql of statements) await platform.env.DB.prepare(sql).run();
  }
  const origin = "https://issuer.example.test";
  const env: Env = {
    ...platform.env,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: randomUUID(),
    GOOGLE_CLIENT_ID: randomUUID(),
    GOOGLE_CLIENT_SECRET: randomUUID(),
  };
  const app = createApp();
  const cookies = new Map<string, string>();
  const api = async (path: string, body?: object, bearer?: string) => {
    const desktopRequest = !!bearer || path === "/api/auth/electron/token";
    const response = await app.request(
      origin + path,
      {
        method: body ? "POST" : "GET",
        headers: {
          origin,
          "content-type": "application/json",
          ...(bearer
            ? { authorization: "Bearer " + bearer }
            : desktopRequest
              ? {}
              : { cookie: [...cookies.values()].join("; ") }),
        },
        ...(body && { body: JSON.stringify(body) }),
      },
      env,
      platform.ctx as unknown as ExecutionContext,
    );
    for (const item of desktopRequest ? [] : response.headers.getSetCookie()) {
      const pair = item.split(";")[0];
      const pos = pair.indexOf("=");
      if (pair.length > pos + 1) cookies.set(pair.slice(0, pos), pair);
      else cookies.delete(pair.slice(0, pos));
    }
    return response;
  };
  let code = randomUUID();
  const claims = {
    sub: randomUUID(),
    email: "creator@example.test",
    email_verified: true,
    name: "Creator",
  };
  const idToken = () =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(randomBytes(32));
  const network = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        url.hostname === "oauth2.googleapis.com" &&
        url.pathname === "/token"
      ) {
        assert.ok(String(init?.body).includes(code));
        return Response.json({
          access_token: randomUUID(),
          token_type: "Bearer",
          expires_in: 300,
          id_token: await idToken(),
        });
      }
      return network(input, init);
    },
  );
  async function browserAuthorization() {
    cookies.clear();
    code = randomUUID();
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      client_id: creationDesktop.clientID,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const startGoogle = () =>
      api("/api/auth/sign-in/social?" + query, {
        provider: "google",
        callbackURL: creationDesktop.completePath + "?" + new URLSearchParams({ state }),
        errorCallbackURL: creationDesktop.errorPath,
      });
    let start = await startGoogle();
    if (start.status === 429) {
      const seconds = Number(start.headers.get("x-retry-after"));
      assert.ok(seconds > 0 && seconds <= 60);
      await new Promise((resolve) => setTimeout(resolve, (seconds + 1) * 1000));
      start = await startGoogle();
    }
    assert.equal(start.status, 200);
    const google = new URL(((await start.json()) as { url: string }).url);
    assert.equal(google.hostname, "accounts.google.com");
    const callback = await api(
      "/api/auth/callback/google?" +
        new URLSearchParams({ code, state: google.searchParams.get("state")! }),
    );
    assert.equal(callback.status, 302);
    const destination = new URL(callback.headers.get("location")!, origin);
    if (destination.pathname === creationDesktop.errorPath)
      return { error: destination.searchParams.get("error") };
    assert.equal(destination.pathname, creationDesktop.completePath);
    assert.equal(destination.searchParams.get("state"), state);
    const handoff = cookies.get("better-auth." + creationDesktop.clientID);
    assert.ok(
      handoff,
      "The web proxy must receive its one-time handoff cookie",
    );
    const decoded = JSON.parse(
      Buffer.from(
        decodeURIComponent(handoff.slice(handoff.indexOf("=") + 1)),
        "base64url",
      ).toString("utf8"),
    );
    assert.equal(decoded.state, state);
    return {
      body: { state, token: decoded.identifier, code_verifier: verifier },
    };
  }
  const { body } = await browserAuthorization();
  assert.ok(body);
  const [first, second] = await Promise.all([
    api("/api/auth/electron/token", body),
    api("/api/auth/electron/token", body),
  ]);
  const winner = [first, second].find((r) => r.ok);
  assert.ok(winner);
  assert.equal([first, second].filter((r) => r.ok).length, 1);
  const session = (await winner.json()) as {
    token: string;
    user: { id: string };
  };
  const reused = await api("/api/auth/get-session", undefined, session.token);
  assert.equal(
    ((await reused.json()) as { user: { id: string } }).user.id,
    session.user.id,
  );
  const cookieOnly = await api(creationDesktop.tokenPath, {});
  assert.equal(cookieOnly.status, 401);
  const desktop = await api(creationDesktop.tokenPath, {}, session.token);
  assert.equal(desktop.status, 200);
  const jwt = ((await desktop.json()) as { token: string }).token;
  const keySet = createLocalJWKSet(
    (await (await api("/api/auth/jwks")).json()) as Parameters<
      typeof createLocalJWKSet
    >[0],
  );
  const verified = await jwtVerify(jwt, keySet, {
    issuer: origin,
    audience: creationDesktop.audience,
    algorithms: ["EdDSA"],
  });
  assert.equal(verified.payload.sub, session.user.id);
  assert.ok(
    verified.payload.exp! - verified.payload.iat! <=
      creationDesktop.proofLifetimeSeconds,
  );
  await assert.rejects(
    jwtVerify(jwt, keySet, { issuer: origin, audience: origin }),
  );
  const cloud = await api("/api/auth/token", undefined, session.token);
  assert.equal(cloud.status, 200);
  await assert.rejects(
    jwtVerify(((await cloud.json()) as { token: string }).token, keySet, {
      issuer: origin,
      audience: creationDesktop.audience,
    }),
  );
  const rejectsForeignAudience = await api(
    "/api/protected/jwt",
    undefined,
    jwt,
  );
  assert.equal(rejectsForeignAudience.status, 401);
  const signOut = await api("/api/auth/sign-out", {}, session.token);
  assert.equal(signOut.status, 200);
  assert.equal(
    (await api(creationDesktop.tokenPath, {}, session.token)).status,
    401,
  );
  const browserSession = await api("/api/auth/get-session");
  assert.equal(
    ((await browserSession.json()) as { user: { id: string } }).user.id,
    session.user.id,
  );
  const fresh = await browserAuthorization();
  assert.ok(fresh.body);
  const wrongVerifier = await api("/api/auth/electron/token", {
    ...fresh.body,
    code_verifier: randomBytes(32).toString("base64url"),
  });
  assert.equal(wrongVerifier.ok, false);
  claims.email = "other-creator@example.test";
  claims.sub = randomUUID();
  const existing = await api("/api/auth/sign-up/email", {
    name: "Existing creator",
    email: claims.email,
    password: randomBytes(24).toString("base64url"),
  });
  assert.equal(existing.status, 200);
  const existingUser = ((await existing.json()) as { user: { id: string } })
    .user;
  const unverified = await browserAuthorization();
  assert.equal(unverified.error, "account_not_linked");
  await env.DB.prepare('UPDATE "user" SET "emailVerified"=1 WHERE id=?')
    .bind(existingUser.id)
    .run();
  const linked = await browserAuthorization();
  assert.ok(linked.body);
  const linkedSession = await api("/api/auth/electron/token", linked.body);
  assert.equal(linkedSession.status, 200);
  assert.equal(
    ((await linkedSession.json()) as { user: { id: string } }).user.id,
    existingUser.id,
  );
  cookies.clear();
  const linkRequest = {
    provider: creationDesktop.provider,
    callbackURL: "/",
    errorCallbackURL: "/?googleLink=failed",
  };
  const linkPath = "/api/auth/link-social";
  assert.equal((await api(linkPath, linkRequest)).status, 401);
  const passwordAccount = await api("/api/auth/sign-up/email", {
    name: "Password account",
    email: "password-owner@example.test",
    password: randomBytes(24).toString("base64url"),
  });
  assert.equal(passwordAccount.status, 200);
  const owner = ((await passwordAccount.json()) as { user: { id: string } })
    .user;
  const completeLink = async () => {
    code = randomUUID();
    const start = await api(linkPath, linkRequest);
    assert.equal(start.status, 200);
    const google = new URL(((await start.json()) as { url: string }).url);
    const query = new URLSearchParams({
      code,
      state: google.searchParams.get("state")!,
    });
    const callback = await api("/api/auth/callback/google?" + query);
    assert.equal(callback.status, 302);
    return new URL(callback.headers.get("location")!, origin);
  };
  claims.sub = randomUUID();
  claims.email = "different@example.test";
  assert.ok((await completeLink()).searchParams.has("error"));
  claims.email = "password-owner@example.test";
  const success = await completeLink();
  assert.equal(success.pathname + success.search, "/");
  const accounts = await api("/api/auth/list-accounts");
  assert.equal(accounts.status, 200);
  assert.ok(
    ((await accounts.json()) as { userId: string; providerId: string }[]).some(
      (account) =>
        account.userId === owner.id && account.providerId === "google",
    ),
  );
  const explicit = await browserAuthorization();
  assert.ok(explicit.body);
  const linkedDesktop = await api("/api/auth/electron/token", explicit.body);
  assert.equal(linkedDesktop.status, 200);
  assert.equal(
    ((await linkedDesktop.json()) as { user: { id: string } }).user.id,
    owner.id,
  );
  env.OAUTH_STRICT = "true";
  assert.equal(
    (await api(creationDesktop.tokenPath, {}, session.token)).status,
    404,
  );
});
