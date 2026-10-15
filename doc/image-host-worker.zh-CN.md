# image-host-worker 接入指南

[English](image-host-worker.md) | 简体中文

业务应用通过该 Worker 上传/下载图片，字节不经过 Worker，客户端也不持有 R2 凭证。

Worker 签发短期预签名 URL（指向 R2 的 S3 端点），客户端凭 URL 与 R2 直连传输。

## 请求链路

```text
客户端 Bearer token -> image-host-worker（控制面） -> 预签名 URL
客户端字节          -> R2（直连，受 TTL 限制）
```

## 上传与下载（curl）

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

## 浏览器上传

需先给桶配置 CORS（见 Worker README）；Worker API 本身已开启 CORS。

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

## API 参考

| 方法与路径 | 说明 |
| --- | --- |
| `POST /v1/uploads` | 请求体 `{ filename?, contentType, sizeBytes? }`。返回 `201` 与 `{ key, method, uploadUrl, expiresAt, headers, maxSizeBytes, publicUrl }`。失败：`400` 请求体非法，`413` 声明大小超限，`415` 类型不在 `ALLOWED_CONTENT_TYPES`。 |
| `POST /v1/uploads/:key/renew` | 为同一 key 重新签发上传地址，无请求体；成功 `200`，对象已上传 `409`。 |
| `GET /v1/files?limit=&cursor=` | 返回 `{ files: [{ key, size, uploaded }], truncated, cursor }`。`limit` 默认 50，上限 500。 |
| `GET /v1/files/:key/url` | 返回 `{ key, url, expiresAt }`。公共模式 `expiresAt` 为 `null`。对象不存在返回 `404`。 |
| `POST /v1/files/:key/commit` | 核查大小与魔数。`200 { ok: true, size, ... }` 或 `422 { ok: false, violations, deleted }`。`?delete=true` 删除违规对象。 |
| `DELETE /v1/files/:key` | 返回 `{ key, deleted: true }`；对象不存在返回 `404`。 |

所有 `/v1/*` 路由要求 `Authorization: Bearer <token>`。支持 `AUTH_TOKENS` 中的 Worker token（全桶管理）和 auth-worker 签发的短期用户 JWT（按用户隔离）。凭证与续期的完整说明见 [Worker API 文档](../image-host-worker/API.zh-CN.md)。

对象 key 形如 `i/2026/10/13/a1b2c3d4e5f60718.png`：日期目录 + 16 位随机十六进制。JWT 用户的 key 还带有 `u/<SHA256(sub)>/` 前缀。新申请会检查随机 key 是否存在，但有效的预签名 PUT 地址可以重复使用，不提供一次性上传保证。

## 桌面工具说明

「把文件 POST 到一个接口、从响应里拿最终 URL」的工具（例如 PicGo 的自定义上传器）与预签名流程不匹配——后者按设计就是两步。请使用能执行上述步骤的 HTTP 客户端；或让这类工具对接一个代理字节的 Worker——本 Worker 刻意不做代理。

本地端到端验证：配置 `.dev.vars` 并启动 Worker 后，运行 `image-host-worker/scripts/e2e.sh`。
