// 集成测试：SELF.fetch 走完整 Worker（miniflare 本地 R2 binding 做真实读写）。
// 预签名 URL 无法在测试里直连真实 R2（没有凭证与网络），其正确性由 presign.test.ts 保证；
// 这里验证路由、鉴权、响应形状，以及 list/commit/delete 对 binding 的真实操作。

import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/types";

const BASE = "https://image-host.test";
const AUTH = { authorization: "Bearer test-token-1" } as Record<string, string>;
const workerEnv = env as unknown as Env;

// PNG 魔数（8 字节）+ IHDR 头部片段：commit 只嗅探前 16 字节，足够。
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
  0x52, 0x00, 0x00, 0x00, 0x01,
]);
const TEXT_BYTES = new TextEncoder().encode("this is definitely not an image");

const KEY_OK = "i/2026/10/13/0011223344556677.png";
const KEY_TEXT = "i/2026/10/13/ffffffffffffffff.png";

describe("image-host-worker", () => {
  it("GET /health returns ok", async () => {
    const res = await SELF.fetch(`${BASE}/health`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("rejects /v1/* without bearer token", async () => {
    const res = await SELF.fetch(`${BASE}/v1/uploads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/png" }),
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/invalid or missing bearer token/);
  });

  it("rejects a wrong token with 401", async () => {
    const res = await SELF.fetch(`${BASE}/v1/uploads`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer wrong-token",
      },
      body: JSON.stringify({ contentType: "image/png" }),
    });
    expect(res.status).toBe(401);
  });

  it("guards /v1/* before routing (unknown /v1 path still needs auth)", async () => {
    const res = await SELF.fetch(`${BASE}/v1/unknown`, { method: "POST" });
    expect(res.status).toBe(401);
  });

  it("returns 404 for unknown path", async () => {
    const res = await SELF.fetch(`${BASE}/nope`);
    expect(res.status).toBe(404);
  });

  it("CORS preflight is allowed", async () => {
    const res = await SELF.fetch(`${BASE}/v1/uploads`, {
      method: "OPTIONS",
      headers: {
        origin: "https://app.example.com",
        "access-control-request-method": "POST",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    expect(res.headers.get("access-control-allow-methods")).toContain("DELETE");
  });

  describe("POST /v1/uploads", () => {
    it("issues a presigned PUT url for an allowed type", async () => {
      const res = await SELF.fetch(`${BASE}/v1/uploads`, {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ filename: "a.png", contentType: "image/png", sizeBytes: 20 }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        key: string;
        method: string;
        uploadUrl: string;
        expiresAt: string;
        headers: Record<string, string>;
        maxSizeBytes: number;
        publicUrl: string | null;
      };
      expect(body.key).toMatch(/^i\/\d{4}\/\d{2}\/\d{2}\/[0-9a-f]{16}\.png$/);
      expect(body.method).toBe("PUT");
      expect(body.uploadUrl).toContain(
        "https://b3838716ec9751a9294f72ae81d4eba3.r2.cloudflarestorage.com/image-bed/",
      );
      expect(body.uploadUrl).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256");
      expect(body.uploadUrl).toContain("X-Amz-Expires=300");
      expect(body.uploadUrl).toContain("X-Amz-SignedHeaders=host");
      expect(body.uploadUrl).toContain("X-Amz-Signature=");
      expect(body.headers["Content-Type"]).toBe("image/png");
      expect(body.maxSizeBytes).toBe(26214400);
      expect(body.publicUrl).toBeNull();
      expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
    });

    it("normalizes content type parameters (charset)", async () => {
      const res = await SELF.fetch(`${BASE}/v1/uploads`, {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ contentType: "image/jpeg; charset=binary" }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { key: string; headers: Record<string, string> };
      expect(body.key).toMatch(/\.jpg$/);
      expect(body.headers["Content-Type"]).toBe("image/jpeg");
    });

    it("rejects a non-whitelisted type with 415 (svg is off by default)", async () => {
      const res = await SELF.fetch(`${BASE}/v1/uploads`, {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ contentType: "image/svg+xml" }),
      });
      expect(res.status).toBe(415);
      const body = (await res.json()) as { allowed: string[] };
      expect(body.allowed).not.toContain("image/svg+xml");
    });

    it("rejects an oversized declared size with 413", async () => {
      const res = await SELF.fetch(`${BASE}/v1/uploads`, {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ contentType: "image/png", sizeBytes: 26214401 }),
      });
      expect(res.status).toBe(413);
    });

    it("rejects invalid JSON / missing contentType with 400", async () => {
      const bad = await SELF.fetch(`${BASE}/v1/uploads`, {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: "not json",
      });
      expect(bad.status).toBe(400);

      const missing = await SELF.fetch(`${BASE}/v1/uploads`, {
        method: "POST",
        headers: { ...AUTH, "content-type": "application/json" },
        body: JSON.stringify({ filename: "a.png" }),
      });
      expect(missing.status).toBe(400);
    });
  });

  describe("management over the R2 binding", () => {
    beforeAll(async () => {
      await workerEnv.BUCKET.put(KEY_OK, PNG_BYTES, {
        httpMetadata: { contentType: "image/png" },
      });
      await workerEnv.BUCKET.put(KEY_TEXT, TEXT_BYTES, {
        httpMetadata: { contentType: "image/png" },
      });
    });

    it("GET /v1/files lists stored objects", async () => {
      const res = await SELF.fetch(`${BASE}/v1/files?limit=100`, { headers: AUTH });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        files: Array<{ key: string; size: number; uploaded: string }>;
        truncated: boolean;
        cursor: string | null;
      };
      const keys = body.files.map((f) => f.key);
      expect(keys).toContain(KEY_OK);
      expect(keys).toContain(KEY_TEXT);
      expect(body.files.find((f) => f.key === KEY_OK)?.size).toBe(PNG_BYTES.length);
      expect(body.truncated).toBe(false);
      expect(body.cursor).toBeNull();
    });

    it("GET /v1/files/:key/url issues a presigned GET url", async () => {
      const res = await SELF.fetch(`${BASE}/v1/files/${KEY_OK}/url`, { headers: AUTH });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { key: string; url: string; expiresAt: string };
      expect(body.key).toBe(KEY_OK);
      expect(body.url).toContain(
        `https://b3838716ec9751a9294f72ae81d4eba3.r2.cloudflarestorage.com/image-bed/${KEY_OK}?`,
      );
      expect(body.url).toContain("X-Amz-Signature=");
      expect(body.expiresAt).toBeTruthy();
    });

    it("GET /v1/files/:key/url returns 404 for a missing object", async () => {
      const res = await SELF.fetch(`${BASE}/v1/files/i/2026/01/01/0000000000000000.png/url`, {
        headers: AUTH,
      });
      expect(res.status).toBe(404);
    });

    it("POST commit accepts a real png", async () => {
      const res = await SELF.fetch(`${BASE}/v1/files/${KEY_OK}/commit`, { method: "POST", headers: AUTH });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; size: number; violations: string[] };
      expect(body.ok).toBe(true);
      expect(body.violations).toEqual([]);
      expect(body.size).toBe(PNG_BYTES.length);
    });

    it("POST commit flags non-image content stored under an image key", async () => {
      const res = await SELF.fetch(`${BASE}/v1/files/${KEY_TEXT}/commit`, { method: "POST", headers: AUTH });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { ok: boolean; violations: string[]; deleted: boolean };
      expect(body.ok).toBe(false);
      expect(body.violations.length).toBeGreaterThan(0);
      expect(body.deleted).toBe(false);

      // 未删除：对象仍在
      const still = await SELF.fetch(`${BASE}/v1/files/${KEY_TEXT}/url`, { headers: AUTH });
      expect(still.status).toBe(200);
    });

    it("POST commit with ?delete=true removes the violating object", async () => {
      const res = await SELF.fetch(`${BASE}/v1/files/${KEY_TEXT}/commit?delete=true`, {
        method: "POST",
        headers: AUTH,
      });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { deleted: boolean };
      expect(body.deleted).toBe(true);

      const gone = await SELF.fetch(`${BASE}/v1/files/${KEY_TEXT}/url`, { headers: AUTH });
      expect(gone.status).toBe(404);
    });

    it("POST commit flags oversize objects (small limit via custom env)", async () => {
      const customEnv = { ...workerEnv, MAX_UPLOAD_BYTES: "10" };
      const res = await app.request(
        `${BASE}/v1/files/${KEY_OK}/commit`,
        { method: "POST", headers: AUTH },
        customEnv,
      );
      expect(res.status).toBe(422);
      const body = (await res.json()) as { violations: string[] };
      expect(body.violations[0]).toMatch(/exceeds limit 10/);
    });

    it("POST commit returns 404 for a missing object", async () => {
      const res = await SELF.fetch(`${BASE}/v1/files/i/2026/01/01/0000000000000000.png/commit`, {
        method: "POST",
        headers: AUTH,
      });
      expect(res.status).toBe(404);
    });

    it("DELETE /v1/files/:key deletes and then 404s", async () => {
      const res = await SELF.fetch(`${BASE}/v1/files/${KEY_OK}`, {
        method: "DELETE",
        headers: AUTH,
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { key: string; deleted: boolean };
      expect(body.deleted).toBe(true);

      const gone = await SELF.fetch(`${BASE}/v1/files/${KEY_OK}/url`, { headers: AUTH });
      expect(gone.status).toBe(404);

      const again = await SELF.fetch(`${BASE}/v1/files/${KEY_OK}`, {
        method: "DELETE",
        headers: AUTH,
      });
      expect(again.status).toBe(404);
    });

    it("public mode returns a permanent URL (PUBLIC_BASE_URL via custom env)", async () => {
      // 前面的删除测试可能已移走该对象，这里幂等重置。
      await workerEnv.BUCKET.put(KEY_OK, PNG_BYTES, {
        httpMetadata: { contentType: "image/png" },
      });
      const customEnv = { ...workerEnv, PUBLIC_BASE_URL: "https://img.example.com/" };
      const res = await app.request(
        `${BASE}/v1/files/${KEY_OK}/url`,
        { headers: AUTH },
        customEnv,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { url: string; expiresAt: string | null };
      expect(body.url).toBe(`https://img.example.com/${KEY_OK}`);
      expect(body.expiresAt).toBeNull();
    });
  });
});
