import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runWithRequestState } from "@better-auth/core/context";
import {
  OAuthGrants,
  oauthRecoveryGuard,
  hashOAuthToken,
} from "../src/oauth-grants";
import { test } from "node:test";
import { createApp } from "../src/app";
import { sendRecoveryMail } from "../src/recovery-mail";
import type { Env } from "../src/types";
const authOrigin = "https://auth.example.test";
function bindings(): Env {
  return {
    BETTER_AUTH_SECRET: crypto.randomUUID(),
    BETTER_AUTH_URL: authOrigin,
    DB: {
      prepare() {
        throw Error("Private database failure details");
      },
      batch() {
        throw Error("Private database failure details");
      },
    } as unknown as D1Database,
    ASSETS: {
      fetch: async () =>
        new Response("<!doctype html><html></html>", {
          headers: { "content-type": "text/html" },
        }),
    } as unknown as Fetcher,
  };
}
test("key storage failures remain service failures instead of invalid credentials", async () => {
  const response = await createApp().request(
    authOrigin + "/api/protected/jwt",
    { headers: { authorization: "Bearer invalid-token" } },
    bindings(),
  );
  assert.equal(response.status, 503);
  assert.equal(
    ((await response.json()) as { error: string }).error,
    "auth_unavailable",
  );
});
test("account pages prevent framing and account responses prevent caching", async () => {
  const app = createApp();
  const page = await app.request(authOrigin + "/sign-in", {}, bindings());
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.match(
    page.headers.get("content-security-policy") ?? "",
    /frame-ancestors 'none'/,
  );
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.equal(page.headers.get("cache-control"), "no-store");
  const info = await app.request(authOrigin + "/api/info", {}, bindings());
  assert.equal(info.headers.get("cache-control"), "no-store");
});
test("production mail credentials cannot be redirected to a test or arbitrary endpoint", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ id: "fixture" }),
  );
  for (const endpoint of [
    "http://127.0.0.1:8765/emails",
    "https://untrusted.example.test/emails",
  ]) {
    await assert.rejects(
      sendRecoveryMail(
        {
          ...bindings(),
          RESEND_API_URL: endpoint,
          RESEND_API_KEY: "local-mail-fixture",
          MAIL_FROM: "Impact <no-reply@example.test>",
        },
        new Request(authOrigin),
        "owner@example.test",
        authOrigin + "/reset-password",
        "fixture-reset-token",
      ),
      /not permitted/,
    );
  }
  assert.equal(fetch.mock.callCount(), 0);
});
test("mail delivery uses a token digest and never repeats an uncertain send", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, options?: RequestInit) => {
      const headers = new Headers(options?.headers);
      assert.match(
        headers.get("idempotency-key") ?? "",
        /^password-reset\/[a-f0-9]{64}$/,
      );
      assert.equal(
        headers.get("idempotency-key")!.includes("fixture-reset-token"),
        false,
      );
      return new Response(null, { status: 503 });
    },
  );
  await assert.rejects(
    sendRecoveryMail(
      {
        ...bindings(),
        RESEND_API_KEY: "local-mail-fixture",
        MAIL_FROM: "Impact <no-reply@example.test>",
      },
      new Request(authOrigin),
      "owner@example.test",
      authOrigin + "/reset-password",
      "fixture-reset-token",
    ),
    /provider rejected/,
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test("OAuth token hashing preserves the provider's existing storage format", async () => {
  assert.equal(
    await hashOAuthToken("legacy-refresh-fixture"),
    createHash("sha256").update("legacy-refresh-fixture").digest("base64url"),
  );
});
test("native request hooks reject a rotation overlapping password recovery", async () => {
  let generation = 0;
  let discarded: unknown;
  const database = {
    prepare: () => ({
      bind: (...values: unknown[]) => ({
        first: async () => ({ generation }),
        run: async () => {
          discarded = values[1];
        },
      }),
    }),
  } as unknown as D1Database;
  const guard = oauthRecoveryGuard(new OAuthGrants(database));
  const before = guard.hooks!.before![0].handler;
  const after = guard.hooks!.after![0].handler;
  await runWithRequestState(new WeakMap(), async () => {
    const context = {
      path: "/oauth2/token",
      method: "POST",
      headers: new Headers(),
      responseHeaders: new Headers(),
      body: { grant_type: "refresh_token", refresh_token: "original-fixture" },
      context: {
        adapter: { findOne: async () => ({ userId: "fixture-user" }) },
        returned: Response.json({ refresh_token: "rotated-fixture" }),
      },
    };
    await before(context as unknown as Parameters<typeof before>[0]);
    generation++;
    await assert.rejects(
      after(context as unknown as Parameters<typeof after>[0]),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "body" in error &&
        (error.body as { error?: string }).error === "invalid_grant",
    );
    assert.equal(discarded, await hashOAuthToken("rotated-fixture"));
  });
});

test("refresh tokens from before recovery stay rejected even if an older issuer stored them late", async () => {
  const database = {
    prepare: () => ({
      bind: () => ({
        first: async () => ({ generation: 1, revoked_at: 2000 }),
      }),
    }),
  } as unknown as D1Database;
  const grants = new OAuthGrants(database);
  const original = await grants.readGeneration("fixture-user");
  assert.throws(() => grants.assertRefreshEligible(original, new Date(1000)));
  assert.throws(() => grants.assertRefreshEligible(original, undefined));
  grants.assertRefreshEligible(original, new Date(3000));
});

test("declared and streamed oversized bodies are rejected before database access", async () => {
  for (const declared of [true, false]) {
    const headers = new Headers({ "content-type": "application/json" });
    const bytes = new TextEncoder().encode("x".repeat(70 * 1024));
    if (declared) headers.set("content-length", String(bytes.length));
    const body = declared
      ? bytes
      : new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        });
    const response = await createApp().request(
      authOrigin + "/api/auth/sign-up/email",
      { method: "POST", headers, body, duplex: "half" } as RequestInit,
      bindings(),
    );
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("a stale verified credential cannot overwrite a later credential", async () => {
  const { passwordCredentials } = await import("../src/password-credentials");
  const initial = {
    id: "fixture-account",
    userId: "fixture-user",
    providerId: "credential",
    password: "original-hash",
  };
  let current = initial;
  let expectedHash: unknown;
  const native = {
    findMany: async () => [current],
    transaction: async (action: (adapter: unknown) => Promise<unknown>) =>
      action(native),
  } as unknown as import("better-auth/adapters").DBAdapter;
  const db = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => {
        if (sql.startsWith('UPDATE "account"')) expectedHash = values[4];
        return {};
      },
    }),
    batch: async () => [{ meta: { changes: 0 } }],
  } as unknown as D1Database;
  const adapter = passwordCredentials(native, db, false);
  await adapter.findMany({ model: "account" });
  current = { ...initial, password: "concurrent-hash" };
  await assert.rejects(
    adapter.transaction(async (transaction) =>
      transaction.update({
        model: "account",
        where: [{ field: "id", value: initial.id }],
        update: { password: "replacement-hash" },
      }),
    ),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      error.status === "CONFLICT",
  );
  assert.equal(expectedHash, "original-hash");
});

test("password sign-in cannot release a session verified before a concurrent password change", async () => {
  const { passwordCredentials } = await import("../src/password-credentials");
  const account = {
    id: "fixture-account",
    userId: "fixture-user",
    providerId: "credential",
    password: "original-hash",
  };
  let deleted: string | undefined;
  const native = {
    findOne: async (input: { model: string }) =>
      input.model === "user"
        ? { id: account.userId, account: [account] }
        : { ...account, password: "concurrent-hash" },
    create: async () => ({ id: "unissued-session", userId: account.userId }),
    delete: async (input: { where: { value: string }[] }) => {
      deleted = input.where[0].value;
    },
  } as unknown as import("better-auth/adapters").DBAdapter;
  const adapter = passwordCredentials(native, {} as D1Database, false);
  await adapter.findOne({
    model: "user",
    where: [{ field: "email", value: "fixture@example.test" }],
    join: { account: true },
  });
  await assert.rejects(
    adapter.create({ model: "session", data: { userId: account.userId } }),
  );
  assert.equal(deleted, "unissued-session");
});
