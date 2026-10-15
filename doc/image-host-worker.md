# image-host-worker integration guide

English | [简体中文](image-host-worker.zh-CN.md)

Use this Worker from applications that need image uploads and downloads without proxying bytes through the Worker or shipping R2 credentials to clients.

The Worker issues short-lived presigned URLs against the R2 S3 endpoint; clients transfer bytes directly with R2.

## Request path

```text
client bearer token -> image-host-worker (control plane) -> presigned URL
client bytes        -> R2 (direct, TTL-limited)
```

## Upload and download (curl)

```bash
# 1. 请求上传 URL（filename 可选，contentType 必填且需在白名单内）
RES="$(curl -s -X POST "$WORKER_URL/v1/uploads" \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"filename":"cover.png","contentType":"image/png"}')"

KEY="$(echo "$RES" | jq -r .key)"
UPLOAD_URL="$(echo "$RES" | jq -r .uploadUrl)"

# 2. 字节直传 R2：按响应里的 headers 发送（URL 有效期默认 5 分钟）
curl -X PUT "$UPLOAD_URL" \
  -H "content-type: image/png" \
  --data-binary @cover.png

# 3. 可选但推荐：核查实际上传（大小上限 + 魔数嗅探），违规可自动删除
curl -X POST "$WORKER_URL/v1/files/$KEY/commit?delete=true" \
  -H "authorization: Bearer $TOKEN"

# 4. 获取下载 URL：私有模式返回短期预签名 URL；公共模式（PUBLIC_BASE_URL）返回永久直链
curl "$WORKER_URL/v1/files/$KEY/url" -H "authorization: Bearer $TOKEN"
```

## Upload from the browser

The bucket needs a CORS rule first (see the Worker README); the Worker API itself is already CORS-enabled.

```js
async function uploadImage(workerUrl, token, file) {
  // 1. 获取预签名 URL
  const res = await fetch(`${workerUrl}/v1/uploads`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ filename: file.name, contentType: file.type, sizeBytes: file.size }),
  });
  if (!res.ok) throw new Error(await res.text());
  const { key, uploadUrl, headers, publicUrl } = await res.json();

  // 2. 直传 R2（不经 Worker）
  const put = await fetch(uploadUrl, { method: "PUT", headers, body: file });
  if (!put.ok) throw new Error(`R2 upload failed: ${put.status}`);

  // 3. 校验上传内容
  const commit = await fetch(`${workerUrl}/v1/files/${key}/commit`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  if (!commit.ok) throw new Error((await commit.json()).violations?.join("; "));

  // 4. 拿下载地址：公共模式直接用 publicUrl；私有模式再请求短期 URL
  if (publicUrl) return publicUrl;
  const urlRes = await fetch(`${workerUrl}/v1/files/${key}/url`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return (await urlRes.json()).url;
}
```

## API reference

| Method and path | Description |
| --- | --- |
| `POST /v1/uploads` | Body `{ filename?, contentType, sizeBytes? }`. Returns `201` with `{ key, method, uploadUrl, expiresAt, headers, maxSizeBytes, publicUrl }`. Rejections: `400` malformed body, `413` declared size over limit, `415` type not in `ALLOWED_CONTENT_TYPES`. |
| `POST /v1/uploads/:key/renew` | Reissues a PUT URL for the same key. No request body. Returns `200`, or `409` if the object is already uploaded. |
| `GET /v1/files?limit=&cursor=` | Returns `{ files: [{ key, size, uploaded }], truncated, cursor }`. `limit` defaults to 50, capped at 500. |
| `GET /v1/files/:key/url` | Returns `{ key, url, expiresAt }`. `expiresAt` is `null` in public mode. `404` if the object does not exist. |
| `POST /v1/files/:key/commit` | Verifies size and magic bytes. `200 { ok: true, size, ... }` or `422 { ok: false, violations, deleted }`. `?delete=true` removes violating objects. |
| `DELETE /v1/files/:key` | Returns `{ key, deleted: true }`, `404` if missing. |

All `/v1/*` routes require `Authorization: Bearer <token>`. Worker tokens from `AUTH_TOKENS` retain full-bucket management access. Short-lived auth-worker JWTs are restricted to the user namespace `u/<SHA256(sub)>/`. See the [Worker API reference](../image-host-worker/API.zh-CN.md) for authentication and upload URL renewal.

Object keys look like `i/2026/10/13/a1b2c3d4e5f60718.png`: date folders plus 16 random hex characters. User JWT uploads prepend `u/<SHA256(sub)>/`. New upload requests check for collisions, but a valid presigned PUT URL can be reused and may overwrite its object.

## Notes for desktop tools

Tools that upload bytes to a single endpoint and expect the final URL in the response (for example PicGo's custom uploader) do not fit the presigned flow, which is two-step by design. Use an HTTP client that follows the steps above, or run such tools against a Worker that proxies bytes—this one deliberately does not.

For local end-to-end verification, run `image-host-worker/scripts/e2e.sh` after configuring `.dev.vars` and starting the Worker.
