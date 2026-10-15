import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import app from "../src/index";
import { canAccessKey } from "../src/auth";
import { sha256Hex } from "../src/crypto";
import type { Env } from "../src/types";

const BASE = "https://image-host.test";
const workerEnv = env as unknown as Env;
const WORKER = "test-token-1";
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
let privateKey: CryptoKey;
let alice: string;
let bob: string;
let prefix: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;

type Upload = { key: string; uploadUrl: string; expiresAt: string; method: string };
async function token(subject = "alice", claims: Record<string, unknown> = {}) {
  return new SignJWT({ sub: subject, iss: "https://auth.test", aud: "https://auth.test", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 900, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test-key" }).sign(privateKey);
}
function request(path: string, bearer: string, method = "GET", body?: unknown, customEnv = workerEnv) {
  return app.request(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, customEnv);
}
async function upload(bearer: string) {
  const response = await request("/v1/uploads", bearer, "POST", { contentType: "image/png", sizeBytes: PNG.length });
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return await response.json() as Upload;
}

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { extractable: true });
  privateKey = pair.privateKey;
  const publicKey = { ...await exportJWK(pair.publicKey), kid: "test-key", alg: "EdDSA", use: "sig" };
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    expect(String(input)).toBe(workerEnv.AUTH_JWKS_URL);
    return Response.json({ keys: [publicKey] });
  });
  alice = await token();
  bob = await token("bob");
  prefix = `u/${await sha256Hex("alice")}/`;
});
afterAll(() => vi.restoreAllMocks());

describe("short-lived user JWTs", () => {
  it("accepts real EdDSA signatures and namespaces uploads by subject", async () => {
    const file = await upload(alice);
    expect(file.key).toMatch(new RegExp(`^${prefix}i/\\d{4}/\\d{2}/\\d{2}/[a-f0-9]{16}\\.png$`));
    expect(new URL(file.uploadUrl).pathname).toBe(`/image-bed/${file.key}`);
    expect(new URL(file.uploadUrl).searchParams.get("X-Amz-Expires")).toBe("300");
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("keeps Worker tokens privileged and compatible with legacy keys", async () => {
    const file = await upload(WORKER);
    expect(file.key).toMatch(/^i\//);
    const userFile = await upload(alice);
    await workerEnv.BUCKET.put(userFile.key, PNG);
    expect((await request(`/v1/files/${userFile.key}/url`, WORKER)).status).toBe(200);
    expect((await request(`/v1/files/${userFile.key}`, WORKER, "DELETE")).status).toBe(200);
  });

  it("allows listing, reading, committing and deleting only the user's objects", async () => {
    const file = await upload(alice);
    const other = await upload(bob);
    const legacy = "i/2026/10/15/0000000000000001.png";
    const second = await upload(alice);
    await workerEnv.BUCKET.put(second.key, PNG);
    await workerEnv.BUCKET.put(file.key, PNG, { httpMetadata: { contentType: "image/png" } });
    await workerEnv.BUCKET.put(other.key, PNG);
    await workerEnv.BUCKET.put(legacy, PNG);
    const listing = await (await request("/v1/files?limit=1", alice)).json() as { files: { key: string }[]; cursor: string | null; truncated: boolean };
    expect(listing.files.length).toBeGreaterThan(0);
    expect(listing.files.every(item => item.key.startsWith(prefix))).toBe(true);
    expect(listing.truncated).toBe(true);
    expect(listing.cursor).toBeTruthy();
    if (listing.cursor) {
      const page = await (await request(`/v1/files?limit=1&cursor=${encodeURIComponent(listing.cursor)}`, alice)).json() as { files: { key: string }[] };
      expect(page.files.length).toBe(1);
      expect(page.files.every(item => item.key.startsWith(prefix))).toBe(true);
    }
    for (const foreign of [other.key, legacy]) {
      expect((await request(`/v1/files/${foreign}/url`, alice)).status).toBe(404);
      expect((await request(`/v1/files/${foreign}/commit?delete=true`, alice, "POST")).status).toBe(404);
      expect((await request(`/v1/files/${foreign}`, alice, "DELETE")).status).toBe(404);
      expect(await workerEnv.BUCKET.head(foreign)).not.toBeNull();
    }
    expect((await request(`/v1/files/${file.key}/url`, alice)).status).toBe(200);
    expect((await request(`/v1/files/${file.key}/commit`, alice, "POST")).status).toBe(200);
    expect((await request(`/v1/files/${file.key}`, alice, "DELETE")).status).toBe(200);
    expect(await workerEnv.BUCKET.head(file.key)).toBeNull();
  });

  it("rejects expired, premature, malformed and mismatched JWTs", async () => {
    for (const claims of [
      { exp: 1 }, { exp: undefined }, { iat: undefined }, { sub: undefined }, { sub: " " },
      { iss: "https://evil.test" }, { aud: "other-service" }, { nbf: Math.floor(Date.now() / 1000) + 60 },
    ]) {
      expect((await request("/v1/files", await token("alice", claims))).status).toBe(401);
    }
    const forged = await new SignJWT({ sub: "alice", exp: Math.floor(Date.now() / 1000) + 60 })
      .setProtectedHeader({ alg: "HS256" }).sign(new Uint8Array(32));
    expect((await request("/v1/files", forged)).status).toBe(401);
    const parts = alice.split(".");
    parts[1] = btoa(JSON.stringify({ sub: "bob", iss: "https://auth.test", aud: "https://auth.test", exp: 9999999999 })).replaceAll("=", "");
    expect((await request("/v1/files", parts.join("."))).status).toBe(401);
  });

  it("fails closed without complete JWT configuration while Worker tokens still work", async () => {
    const customEnv = { ...workerEnv, AUTH_JWKS_URL: undefined };
    expect((await request("/v1/files", alice, "GET", undefined, customEnv)).status).toBe(401);
    expect((await request("/v1/files", WORKER, "GET", undefined, customEnv)).status).toBe(200);
  });

  it("denies JWTs when JWKS cannot be fetched, without breaking Worker tokens", async () => {
    const customEnv = { ...workerEnv, AUTH_JWKS_URL: "https://unreachable-auth.test/jwks" };
    fetchSpy.mockRejectedValueOnce(new Error("JWKS unavailable"));
    expect((await request("/v1/files", alice, "GET", undefined, customEnv)).status).toBe(401);
    expect((await request("/v1/files", WORKER, "GET", undefined, customEnv)).status).toBe(200);
  });

  it("validates malformed upload parameters instead of returning internal errors", async () => {
    for (const body of [null, [], { contentType: 123 }, { contentType: "image/png", sizeBytes: -1 }, { contentType: "image/png", sizeBytes: "20" }]) {
      expect((await request("/v1/uploads", WORKER, "POST", body)).status).toBe(400);
    }
  });

  it("rejects ambiguous object paths before URL signing", () => {
    const principal = { kind: "user" as const, subject: "alice", prefix };
    for (const suffix of ["../other.png", "i/../../other.png", "%2e%2e/other.png", "i\\other.png", "i//other.png", "i/a.png?query", "i/a.png#hash"]) {
      expect(canAccessKey(principal, prefix + suffix)).toBe(false);
    }
  });
});

describe("upload URL renewal", () => {
  it("reissues an address for the same key with the current TTL", async () => {
    const file = await upload(alice);
    const renewed = await request(`/v1/uploads/${file.key}/renew`, alice, "POST", undefined, { ...workerEnv, PRESIGN_TTL_SECONDS: "120" });
    expect(renewed.status).toBe(200);
    const body = await renewed.json() as Upload;
    expect(body.key).toBe(file.key);
    expect(new URL(body.uploadUrl).searchParams.get("X-Amz-Expires")).toBe("120");
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 110000);
  });

  it("renews legacy uploads with a Worker token", async () => {
    const file = await upload(WORKER);
    expect((await request(`/v1/uploads/${file.key}/renew`, WORKER, "POST")).status).toBe(200);
    expect((await request(`/v1/uploads/${file.key}/renew`, alice, "POST")).status).toBe(404);
  });

  it("denies cross-user renewal and expired authentication", async () => {
    const file = await upload(alice);
    expect((await request(`/v1/uploads/${file.key}/renew`, bob, "POST")).status).toBe(404);
    expect((await request(`/v1/uploads/${file.key}/renew`, await token("alice", { exp: 1 }), "POST")).status).toBe(401);
  });

  it("rejects already uploaded objects, malformed keys and disabled types", async () => {
    const file = await upload(alice);
    await workerEnv.BUCKET.put(file.key, PNG);
    expect((await request(`/v1/uploads/${file.key}/renew`, alice, "POST")).status).toBe(409);
    const pending = await upload(alice);
    expect((await request(`/v1/uploads/${pending.key}/renew`, alice, "POST", undefined, { ...workerEnv, ALLOWED_CONTENT_TYPES: "image/jpeg" })).status).toBe(415);
    expect((await request(`/v1/uploads/${prefix}anything.png/renew`, alice, "POST")).status).toBe(400);
  });
});
