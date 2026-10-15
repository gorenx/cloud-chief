import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { isAuthorized } from "./auth";
import {
  allowedContentTypes,
  maxUploadBytes,
  publicBaseUrl,
  requirePresignConfig,
  r2S3Host,
  ttlSeconds,
} from "./config";
import { extForContentType, generateObjectKey, normalizeContentType } from "./keys";
import { presign, type Presigned } from "./presign";
import type { Env } from "./types";
import { commitObject } from "./verify";

const app = new Hono<{ Bindings: Env }>();

app.use(
  "*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: ["authorization", "content-type"],
  }),
);

app.get("/health", (c) => c.text("ok"));

app.use("/v1/*", async (c, next) => {
  if (!(await isAuthorized(c.req.header("authorization"), c.env))) {
    throw new HTTPException(401, { message: "invalid or missing bearer token" });
  }
  await next();
});

// 预签名统一入口：R2 path-style，region auto，TTL 来自配置。
async function presignFor(env: Env, method: "GET" | "PUT", key: string): Promise<Presigned> {
  const problem = requirePresignConfig(env);
  if (problem) throw new HTTPException(500, { message: problem });
  return presign({
    method,
    host: r2S3Host(env),
    path: `/${env.R2_BUCKET}/${key}`,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    region: "auto",
    expiresInSeconds: ttlSeconds(env),
  });
}

app.post("/v1/uploads", async (c) => {
  let body: { filename?: string; contentType?: string; sizeBytes?: number };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }

  const contentType = normalizeContentType(body.contentType);
  if (!contentType) return c.json({ error: "contentType is required" }, 400);

  const allowed = allowedContentTypes(c.env);
  if (!allowed.includes(contentType)) {
    return c.json({ error: `content type not allowed: ${contentType}`, allowed }, 415);
  }
  const ext = extForContentType(contentType);
  if (!ext) {
    return c.json({ error: `no extension mapping for content type: ${contentType}` }, 415);
  }

  const max = maxUploadBytes(c.env);
  if (typeof body.sizeBytes === "number" && body.sizeBytes > max) {
    return c.json({ error: `declared size ${body.sizeBytes} exceeds limit ${max}` }, 413);
  }

  // 随机 key + 存在性检查，避免覆盖既有对象（碰撞概率 ~2^-64，一次重试足够）。
  let key = generateObjectKey(ext);
  if (await c.env.BUCKET.head(key)) {
    key = generateObjectKey(ext);
    if (await c.env.BUCKET.head(key)) {
      return c.json({ error: "key collision, please retry" }, 500);
    }
  }

  const signed = await presignFor(c.env, "PUT", key);
  const base = publicBaseUrl(c.env);
  return c.json(
    {
      key,
      method: "PUT",
      uploadUrl: signed.url,
      expiresAt: signed.expiresAt.toISOString(),
      // 客户端直传时应携带的请求头。Content-Type 不参与签名，但 R2 按它存储。
      headers: { "Content-Type": contentType },
      maxSizeBytes: max,
      publicUrl: base ? `${base}/${key}` : null,
    },
    201,
  );
});

app.get("/v1/files", async (c) => {
  const limitRaw = Number.parseInt(c.req.query("limit") ?? "", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 50;
  const listing = await c.env.BUCKET.list({
    limit,
    cursor: c.req.query("cursor") || undefined,
  });
  return c.json({
    files: listing.objects.map((o) => ({
      key: o.key,
      size: o.size,
      uploaded: o.uploaded.toISOString(),
    })),
    truncated: listing.truncated,
    cursor: listing.truncated ? listing.cursor : null,
  });
});

app.get("/v1/files/:key{.+}/url", async (c) => {
  const key = c.req.param("key");
  if (!(await c.env.BUCKET.head(key))) {
    return c.json({ error: "object not found" }, 404);
  }

  const base = publicBaseUrl(c.env);
  if (base) {
    return c.json({ key, url: `${base}/${key}`, expiresAt: null });
  }
  const signed = await presignFor(c.env, "GET", key);
  return c.json({
    key,
    url: signed.url,
    expiresAt: signed.expiresAt.toISOString(),
  });
});

app.post("/v1/files/:key{.+}/commit", async (c) => {
  const key = c.req.param("key");
  const result = await commitObject(c.env, key, c.req.query("delete") === "true");
  return c.json(result.body, result.status as 200 | 404 | 422);
});

app.delete("/v1/files/:key{.+}", async (c) => {
  const key = c.req.param("key");
  if (!(await c.env.BUCKET.head(key))) {
    return c.json({ error: "object not found" }, 404);
  }
  await c.env.BUCKET.delete(key);
  return c.json({ key, deleted: true });
});

app.notFound((c) =>
  c.json(
    {
      error: "not found",
      hint: "use POST /v1/uploads, GET /v1/files, GET /v1/files/:key/url, POST /v1/files/:key/commit, DELETE /v1/files/:key",
    },
    404,
  ),
);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message }, err.status);
  }
  return c.json({ error: "internal error", detail: (err as Error).message }, 500);
});

export default app;
