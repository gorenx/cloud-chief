/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env, applyD1Migrations } from "cloudflare:test";
import {
  beforeAll,
  beforeEach,
  afterAll,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import app from "../src/index";
import { SkillPublishing } from "../src/publishing/publishing";
import { R2Artifacts } from "../src/adapters/artifacts";
import type { Env } from "../src/adapters/environment";
import { D1SkillRecords } from "../src/adapters/records";
import { sha256 } from "../src/http/problems";
import {
  manifestSchema,
  type Manifest,
  type Operation,
  type OperationRequest,
} from "../src/contracts/skills";
const bindings = env as unknown as Env & {
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
};
const base = "https://skill.test";
const artifact = new TextEncoder().encode(
  "Immutable transport fixture; semantic ZIP inspection belongs to the publishing client.",
);
let publisher: string;
let user: string;
let expired: string;
let privateKey: CryptoKey;
let fetchSpy: ReturnType<typeof vi.spyOn>;
async function sign(subject: string, expiration = 3600) {
  return new SignJWT({ sub: subject })
    .setProtectedHeader({ alg: "EdDSA", kid: "worker-tests" })
    .setIssuer("https://auth.test")
    .setAudience("https://auth.test")
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + expiration)
    .sign(privateKey);
}
function request(
  path: string,
  method = "GET",
  body?: unknown,
  token?: string,
  headers: Record<string, string> = {},
) {
  return app.request(
    base + path,
    {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    bindings,
  );
}
async function json<T>(response: Response) {
  return (await response.json()) as T;
}
async function fixture(
  packageId = "writing",
  releaseId = "writing-v1",
  releaseVersion = "1.0.0",
  expectedGeneration = 0,
): Promise<OperationRequest> {
  const digest = await sha256(artifact);
  const manifest: Manifest = {
    schemaVersion: 1,
    packageId,
    releaseId,
    version: releaseVersion,
    license: "MIT",
    notes: "Fixture release",
    minImpactVersion: "0.1.0",
    platforms: ["darwin", "linux", "win32"],
    runtime: "",
    skills: [
      {
        key: "writing",
        name: "writing",
        description: "Write a grounded draft",
        entry: "SKILL.md",
      },
    ],
    files: [{ path: "SKILL.md", size: artifact.length, sha256: digest }],
    artifact: {
      sha256: digest,
      size: artifact.length,
      mediaType: "application/zip",
    },
  };
  return {
    operationId: crypto.randomUUID(),
    action: "publish_release",
    expectedGeneration,
    package: {
      id: packageId,
      slug: packageId,
      title: "Writing",
      summary: "Writing skills",
      category: "Writing",
    },
    manifest,
    listed: true,
  };
}
async function prepare(r: OperationRequest) {
  const response = await request(
    "/admin/v1/skills/operations",
    "POST",
    r,
    publisher,
  );
  expect(response.status).toBe(202);
  return json<Operation>(response);
}
async function upload(r: OperationRequest, bytes = artifact) {
  return app.request(
    `${base}/admin/v1/skills/operations/${r.operationId}/artifact`,
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${publisher}`,
        "content-length": String(bytes.length),
      },
      body: new Uint8Array(bytes),
    },
    bindings,
  );
}
async function commit(r: OperationRequest) {
  return request(
    `/admin/v1/skills/operations/${r.operationId}/commit`,
    "POST",
    undefined,
    publisher,
  );
}
async function publish(r?: OperationRequest) {
  const value = r ?? (await fixture());
  await prepare(value);
  const response = await upload(value);
  expect(response.status).toBe(200);
  expect((await commit(value)).status).toBe(200);
  return value;
}
beforeAll(async () => {
  await applyD1Migrations(bindings.DB, bindings.TEST_MIGRATIONS);
  const pair = await generateKeyPair("EdDSA", { extractable: true });
  privateKey = pair.privateKey;
  const publicKey = {
    ...(await exportJWK(pair.publicKey)),
    alg: "EdDSA",
    kid: "worker-tests",
    use: "sig",
  };
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === bindings.AUTH_JWKS_URL)
      return Response.json({ keys: [publicKey] });
    if (url.endsWith("/api/auth/sign-in/email"))
      return Response.json({
        token: "opaque-session-created-by-existing-auth",
      });
    if (url.endsWith("/api/auth/token"))
      return Response.json({ token: publisher });
    if (url.endsWith("/api/auth/sign-out"))
      return Response.json({ success: true });
    throw Error("Unexpected authentication request");
  });
  publisher = await sign("publisher");
  user = await sign("reader");
  expired = await sign("reader", -1);
});
afterAll(() => vi.restoreAllMocks());
beforeEach(async () => {
  await bindings.DB.batch(
    ["catalog_commits", "operations", "releases", "packages"]
      .map((table) => bindings.DB.prepare(`DELETE FROM ${table}`))
      .concat(
        bindings.DB.prepare(
          "UPDATE catalog_state SET generation=0,revision=0 WHERE id=1",
        ),
      ),
  );
  const listed = await bindings.BUCKET.list();
  await Promise.all(listed.objects.map((o) => bindings.BUCKET.delete(o.key)));
});
describe("published catalog and authority", () => {
  it("classifies malformed JWT payloads as invalid credentials", async () => {
    const header = btoa(
      JSON.stringify({
        alg: "EdDSA",
        kid: "worker-tests",
        crit: ["unsupported"],
        unsupported: true,
      }),
    ).replace(/=+$/, "");
    const response = await request(
      "/admin/v1/session",
      "GET",
      undefined,
      `${header}.e30.AA`,
    );
    expect(response.status).toBe(401);
  });
  it("forwards only the trusted edge identity for same-zone Auth calls", async () => {
    await request(
      "/admin/auth/sign-in",
      "POST",
      { email: "publisher@example.test", password: "fixture-password" },
      undefined,
      {
        origin: base,
        "cf-connecting-ip": "198.51.100.40",
        "x-real-ip": "spoofed-client",
      },
    );
    const call = [...fetchSpy.mock.calls]
      .reverse()
      .find(([url]) => String(url).endsWith("/api/auth/sign-in/email"));
    const headers = new Headers(call?.[1]?.headers);
    expect(headers.get("x-real-ip")).toBe("198.51.100.40");
  });
  it("preserves Auth rate limits and their retry deadline", async () => {
    fetchSpy.mockImplementationOnce(
      async () =>
        new Response(null, { status: 429, headers: { "x-retry-after": "7" } }),
    );
    const response = await request(
      "/admin/auth/sign-in",
      "POST",
      { email: "publisher@example.test", password: "fixture-password" },
      undefined,
      { origin: base },
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
  });
  it("binds cookie mutations to the publisher displayed by the browser", async () => {
    const response = await request(
      "/admin/auth/sign-in",
      "POST",
      { email: "publisher@example.test", password: "fixture-password" },
      undefined,
      { origin: base },
    );
    const cookie = response.headers.get("set-cookie")!;
    for (const expected of [undefined, "another-publisher"]) {
      const result = await request(
        "/admin/v1/skills/operations",
        "POST",
        await fixture(),
        undefined,
        {
          origin: base,
          cookie,
          ...(expected ? { "x-publisher-subject": expected } : {}),
        },
      );
      expect(result.status).toBe(409);
    }
    expect(
      (await new D1SkillRecords(bindings.DB).read()).operations,
    ).toHaveLength(0);
    const matching = await request(
      "/admin/v1/skills/operations",
      "POST",
      await fixture(),
      undefined,
      { origin: base, cookie, "x-publisher-subject": "publisher" },
    );
    expect(matching.status).toBe(202);
  });
  it("does not load private publication receipts on anonymous reads", async () => {
    await publish();
    const read = vi.spyOn(D1SkillRecords.prototype, "read");
    try {
      const response = await request("/v1/skills/packages");
      expect(response.status).toBe(200);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });
  it("normalizes semantic version aliases without discarding build identities", async () => {
    const value = await fixture();
    if (value.action !== "publish_release")
      throw Error("Expected publication fixture");
    expect(
      manifestSchema.parse({ ...value.manifest, version: "v1.0.0" }).version,
    ).toBe("1.0.0");
    expect(
      manifestSchema.safeParse({ ...value.manifest, version: "1.0.0+build.1" })
        .success,
    ).toBe(true);
  });

  it("prevents a second release using an alias of an already published version", async () => {
    await publish(await fixture("writing", "writing-v1", "v1.0.0"));
    const repeated = await fixture("writing", "writing-copy", "1.0.0", 1);
    const response = await request(
      "/admin/v1/skills/operations",
      "POST",
      repeated,
      publisher,
    );
    expect(response.status).toBe(409);
    expect((await json<{ code: string }>(response)).code).toBe(
      "release_exists",
    );
    expect(
      (await new D1SkillRecords(bindings.DB).read()).releases,
    ).toHaveLength(1);
  });
  it("preserves a skill key when a removed skill returns in a later release", async () => {
    await publish();
    const middle = await fixture("writing", "writing-v2", "2.0.0", 1);
    if (middle.action !== "publish_release")
      throw Error("Expected publication fixture");
    middle.manifest.skills[0].name = "different-skill";
    middle.manifest.skills[0].key = "different-skill";
    await publish(middle);
    const next = await fixture("writing", "writing-v3", "3.0.0", 2);
    if (next.action !== "publish_release")
      throw Error("Expected publication fixture");
    next.manifest.skills[0].key = "changed-key";
    const response = await request(
      "/admin/v1/skills/operations",
      "POST",
      next,
      publisher,
    );
    expect(response.status).toBe(409);
    expect((await json<{ code: string }>(response)).code).toBe(
      "skill_identity",
    );
  });
  it("keeps browsing anonymous and all byte access authenticated", async () => {
    expect((await request("/v1/skills/packages")).status).toBe(200);
    await publish();
    const path = "/v1/skills/packages/writing/releases/writing-v1/artifact";
    for (const method of ["GET", "HEAD"])
      expect((await request(path, method)).status).toBe(401);
    expect(
      (await request(path, "GET", undefined, undefined, { range: "bytes=0-4" }))
        .status,
    ).toBe(401);
    expect((await request(path, "GET", undefined, expired)).status).toBe(401);
    const response = await request(path, "GET", undefined, user);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(artifact);
    const detail = await json<Record<string, unknown>>(
      await request("/v1/skills/packages/writing"),
    );
    expect(JSON.stringify(detail)).not.toContain("artifacts/sha256");
    expect(JSON.stringify(detail)).not.toContain("publisher_id");
    expect(
      (await request("/admin/v1/catalog", "GET", undefined, user)).status,
    ).toBe(403);
  });
  it("uses existing Auth sessions and enforces origin checks for cookie mutations", async () => {
    const forbidden = await request("/admin/auth/sign-in", "POST", {
      email: "publisher@example.test",
      password: "not-a-real-password",
    });
    expect(forbidden.status).toBe(403);
    const login = await request(
      "/admin/auth/sign-in",
      "POST",
      { email: "publisher@example.test", password: "not-a-real-password" },
      undefined,
      { origin: base },
    );
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-skill_session=/);
    expect(cookie).not.toContain("Domain=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Strict");
    expect(
      (
        await request("/admin/v1/session", "GET", undefined, undefined, {
          cookie,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(
          "/admin/v1/skills/operations",
          "POST",
          await fixture(),
          undefined,
          { cookie, origin: "https://untrusted.test" },
        )
      ).status,
    ).toBe(403);
    const logout = await request(
      "/admin/auth/sign-out",
      "POST",
      undefined,
      undefined,
      { cookie, origin: base },
    );
    expect(logout.status).toBe(200);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
  });
  it("retains exact operation identity and publishes atomically after a lost reply", async () => {
    const r = await fixture();
    await prepare(r);
    expect((await request("/v1/skills/packages")).status).toBe(200);
    expect(
      (await json<{ items: unknown[] }>(await request("/v1/skills/packages")))
        .items,
    ).toHaveLength(0);
    expect((await commit(r)).status).toBe(409);
    expect((await upload(r)).status).toBe(200);
    expect((await commit(r)).status).toBe(200);
    const retained = await json<Operation>(
      await request(
        `/admin/v1/skills/operations/${r.operationId}`,
        "GET",
        undefined,
        publisher,
      ),
    );
    expect(retained.state).toBe("completed");
    expect(retained.result?.releaseId).toBe("writing-v1");
    expect((await prepare(r)).state).toBe("completed");
    expect((await commit(r)).status).toBe(200);
    const snapshot = await new D1SkillRecords(bindings.DB).read();
    expect(snapshot.releases).toHaveLength(1);
    expect(snapshot.revision).toBe(1);
    const different = { ...r, listed: false };
    expect(
      (
        await request(
          "/admin/v1/skills/operations",
          "POST",
          different,
          publisher,
        )
      ).status,
    ).toBe(409);
  });
  it("rejects mismatched bytes and prevents cancelled operations publishing", async () => {
    const r = await fixture();
    await prepare(r);
    const wrong = new Uint8Array(artifact);
    wrong[0] ^= 1;
    expect((await upload(r, wrong)).status).toBe(503);
    expect(
      (
        await request(
          `/admin/v1/skills/operations/${r.operationId}/cancel`,
          "POST",
          undefined,
          publisher,
        )
      ).status,
    ).toBe(200);
    expect((await upload(r)).status).toBe(409);
    expect((await commit(r)).status).toBe(409);
    expect(
      (await json<{ items: unknown[] }>(await request("/v1/skills/packages")))
        .items,
    ).toHaveLength(0);
  });
  it("cannot cancel a committed publication or overwrite its immutable version", async () => {
    const r = await publish();
    const cancelled = await json<Operation>(
      await request(
        `/admin/v1/skills/operations/${r.operationId}/cancel`,
        "POST",
        undefined,
        publisher,
      ),
    );
    expect(cancelled.state).toBe("completed");
    const next = await fixture("writing", "different-release", "1.0.0", 1);
    expect(
      (await request("/admin/v1/skills/operations", "POST", next, publisher))
        .status,
    ).toBe(409);
  });
  it("rolls back the entire stale D1 batch and preserves the winning commit", async () => {
    const records = new D1SkillRecords(bindings.DB);
    const snapshot = await records.read();
    const writes = await Promise.allSettled([
      records.commit(snapshot, "first", "test", [
        {
          sql: "INSERT INTO packages VALUES(?,?,?,?,?,?,?,?,?)",
          values: [
            "first",
            "first",
            "First",
            "First package",
            "test",
            1,
            0,
            null,
            "2026-01-01",
          ],
        },
      ]),
      records.commit(snapshot, "second", "test", [
        {
          sql: "INSERT INTO packages VALUES(?,?,?,?,?,?,?,?,?)",
          values: [
            "second",
            "second",
            "Second",
            "Second package",
            "test",
            1,
            0,
            null,
            "2026-01-01",
          ],
        },
      ]),
    ]);
    expect(writes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await records.read()).packages).toHaveLength(1);
  });
  it("rejects stale package generations and invalidates catalog cursors after publication", async () => {
    await publish(await fixture("alpha", "alpha-v1"));
    const beta = await fixture("Beta", "beta-v1");
    if (beta.action === "publish_release") beta.package.slug = "beta";
    await publish(beta);
    const page = await json<{
      items: { id: string }[];
      nextCursor: string;
    }>(await request("/v1/skills/packages?limit=1"));
    expect(page.nextCursor).toBeTruthy();
    expect(page.items.map((item) => item.id)).toEqual(["Beta"]);
    const second = await json<{ items: { id: string }[] }>(
      await request(
        `/v1/skills/packages?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
      ),
    );
    expect(second.items.map((item) => item.id)).toEqual(["alpha"]);
    await publish(await fixture("gamma", "gamma-v1"));
    expect(
      (
        await request(
          `/v1/skills/packages?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
        )
      ).status,
    ).toBe(409);
    const stale = await fixture("alpha", "alpha-v2", "2.0.0", 0);
    expect(
      (await request("/admin/v1/skills/operations", "POST", stale, publisher))
        .status,
    ).toBe(409);
  });
  it("keeps skill pages and release metadata fixed after later publications", async () => {
    await publish(await fixture("alpha", "alpha-v1"));
    await publish(await fixture("beta", "beta-v1"));
    const first = await json<{
      items: { packageId: string; packageName: string }[];
      publicationBound: number;
      nextCursor: string;
    }>(await request("/v1/skills/catalog?limit=1"));
    expect(first.items.map((item) => item.packageId)).toEqual(["alpha"]);
    const next = await fixture("beta", "beta-v2", "2.0.0", 1);
    if (next.action !== "publish_release") throw new Error("Invalid fixture");
    next.package.title = "Changed title";
    await publish(next);
    const second = await json<{
      items: { packageId: string; packageName: string; version: string }[];
      publicationBound: number;
    }>(
      await request(
        `/v1/skills/catalog?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
      ),
    );
    expect(second.publicationBound).toBe(first.publicationBound);
    expect(second.items).toHaveLength(1);
    expect(second.items[0]).toMatchObject({
      packageId: "beta",
      packageName: "Writing",
      version: "1.0.0",
    });
    const refreshed = await json<{
      items: { packageId: string; packageName: string; version: string }[];
    }>(await request("/v1/skills/catalog"));
    expect(
      refreshed.items.find((item) => item.packageId === "beta"),
    ).toMatchObject({ packageName: "Changed title", version: "2.0.0" });
  });
  it("serves exact ranges, head metadata and If-Range fallback", async () => {
    await publish();
    const path = "/v1/skills/packages/writing/releases/writing-v1/artifact";
    const partial = await request(path, "GET", undefined, user, {
      range: "bytes=2-8",
    });
    expect(partial.status).toBe(206);
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(
      artifact.slice(2, 9),
    );
    expect(partial.headers.get("content-range")).toBe(
      `bytes 2-8/${artifact.length}`,
    );
    const suffix = await request(path, "GET", undefined, user, {
      range: "bytes=-4",
    });
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(
      artifact.slice(-4),
    );
    const fallback = await request(path, "GET", undefined, user, {
      range: "bytes=2-8",
      "if-range": '"another-version"',
    });
    expect(fallback.status).toBe(200);
    const head = await request(path, "HEAD", undefined, user);
    expect(head.headers.get("content-length")).toBe(String(artifact.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    for (const range of [
      "bytes=0-2,4-6",
      "bytes=999999-",
      "bytes=-0",
      "invalid",
    ])
      expect(
        (await request(path, "GET", undefined, user, { range })).status,
      ).toBe(416);
  });
  it("withdraws new downloads without deleting the artifact or published release", async () => {
    await publish();
    const action: OperationRequest = {
      operationId: crypto.randomUUID(),
      action: "set_listing",
      packageId: "writing",
      expectedGeneration: 1,
      enabled: false,
    };
    await prepare(action);
    expect((await commit(action)).status).toBe(200);
    expect(
      (
        await request(
          "/v1/skills/packages/writing/releases/writing-v1/artifact",
          "GET",
          undefined,
          user,
        )
      ).status,
    ).toBe(410);
    expect((await bindings.BUCKET.list()).objects).toHaveLength(1);
    expect(
      (await new D1SkillRecords(bindings.DB).read()).releases,
    ).toHaveLength(1);
  });
  it("reports JWKS transport failure as unavailable rather than rejecting an account", async () => {
    const failureEnv = {
      ...bindings,
      AUTH_BASE_URL: "https://offline-auth.test",
      AUTH_JWKS_URL: "https://offline-auth.test/jwks",
    };
    const response = await app.request(
      base + "/admin/v1/session",
      { headers: { authorization: `Bearer ${publisher}` } },
      failureEnv,
    );
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain(
      "Unexpected authentication",
    );
  });
  it("keeps version history while changing recommendation and download availability", async () => {
    await publish();
    await publish(await fixture("writing", "writing-v2", "2.0.0", 1));
    const recommend: OperationRequest = {
      operationId: crypto.randomUUID(),
      action: "set_recommended_release",
      packageId: "writing",
      releaseId: "writing-v1",
      expectedGeneration: 2,
    };
    await prepare(recommend);
    expect((await commit(recommend)).status).toBe(200);
    const disable: OperationRequest = {
      operationId: crypto.randomUUID(),
      action: "set_release_availability",
      packageId: "writing",
      releaseId: "writing-v2",
      enabled: false,
      expectedGeneration: 3,
    };
    await prepare(disable);
    expect((await commit(disable)).status).toBe(200);
    expect(
      (
        await request(
          "/v1/skills/packages/writing/releases/writing-v2/artifact",
          "GET",
          undefined,
          user,
        )
      ).status,
    ).toBe(410);
    expect(
      (
        await request(
          "/v1/skills/packages/writing/releases/writing-v1/artifact",
          "HEAD",
          undefined,
          user,
        )
      ).status,
    ).toBe(200);
    const state = await new D1SkillRecords(bindings.DB).read();
    expect(state.releases).toHaveLength(2);
    expect(state.packages[0].recommendedReleaseId).toBe("writing-v1");
  });
  it("closes publication when cancellation wins during slow external upload", async () => {
    const request = await fixture();
    const records = new D1SkillRecords(bindings.DB);
    const real = new R2Artifacts(bindings.BUCKET);
    let publishing: SkillPublishing;
    publishing = new SkillPublishing(records, {
      key: (m) => real.key(m),
      verify: (m) => real.verify(m),
      receive: async (m, body, length) => {
        await real.receive(m, body, length);
        await publishing.cancel(request.operationId, "publisher");
      },
    });
    await publishing.prepare(request, "publisher");
    const body = new Request("https://upload.test", {
      method: "PUT",
      body: artifact,
    }).body!;
    await expect(
      publishing.upload(
        request.operationId,
        "publisher",
        body,
        artifact.length,
      ),
    ).rejects.toMatchObject({ code: "operation_cancelled" });
    const snapshot = await records.read();
    expect(snapshot.operations[0].state).toBe("cancelled");
    expect(snapshot.releases).toHaveLength(0);
    expect((await bindings.BUCKET.list()).objects).toHaveLength(1);
  });
  it("reconciles an R2 write whose successful response was lost", async () => {
    const request = await fixture();
    if (request.action !== "publish_release")
      throw Error("Expected publication fixture");
    const bucket = {
      head: (key: string) => bindings.BUCKET.head(key),
      put: async (...args: Parameters<R2Bucket["put"]>) => {
        await bindings.BUCKET.put(...args);
        throw Error("Simulated lost storage reply");
      },
    } as unknown as R2Bucket;
    const artifacts = new R2Artifacts(bucket);
    const publishing = new SkillPublishing(
      new D1SkillRecords(bindings.DB),
      artifacts,
    );
    await publishing.prepare(request, "publisher");
    const body = new Request("https://upload.test", {
      method: "PUT",
      body: artifact,
    }).body!;
    const uploaded = await publishing.upload(
      request.operationId,
      "publisher",
      body,
      artifact.length,
    );
    expect(uploaded.state).toBe("verified");
    const committed = await publishing.commit(request.operationId, "publisher");
    expect(committed.state).toBe("completed");
    expect((await bindings.BUCKET.list()).objects).toHaveLength(1);
  });
});
