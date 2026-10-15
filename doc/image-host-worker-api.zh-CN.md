# 图床 API 文档

API 地址：`https://image-host-worker.jgr-great.workers.dev`

公开图片地址：`https://img.angoren.com`

本文描述当前部署配置。上传流程为：申请预签名地址 → 直传图片到 R2 → 校验图片 → 使用公开图片链接。当前没有接收 `multipart/form-data` 的单次上传接口。

## 鉴权与限制

所有 `/v1/*` 接口需要请求头：

```http
Authorization: Bearer <TOKEN>
```

`TOKEN` 是 Worker Secret `AUTH_TOKENS` 中的调用令牌，不是 Cloudflare API Token 或 R2 密钥。当前令牌没有用户级权限隔离，持有有效令牌即可查询和删除桶中的对象。

`GET /health` 和公开图片链接无需鉴权。

| 项目 | 当前配置 |
| --- | --- |
| 允许的类型 | `image/jpeg`、`image/png`、`image/gif`、`image/webp`、`image/avif` |
| 大小上限 | 25 MiB，即 26214400 字节 |
| 上传地址有效期 | 300 秒 |
| 公开图片地址 | 无签名过期时间；对象存在且域名公开可访问时有效 |

## 接口概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查 |
| POST | `/v1/uploads` | 申请上传地址 |
| GET | `/v1/files` | 分页查询文件 |
| GET | `/v1/files/{key}/url` | 获取图片地址 |
| POST | `/v1/files/{key}/commit` | 校验上传内容 |
| DELETE | `/v1/files/{key}` | 删除文件 |

`{key}` 使用完整对象路径，保留其中的 `/`，例如 `i/2026/10/14/0011223344556677.png`。服务生成的 key 使用 UTC 日期及随机名称。

## 1. 申请上传地址

```http
POST /v1/uploads
Authorization: Bearer <TOKEN>
Content-Type: application/json
```

请求示例：

```json
{
  "filename": "cover.png",
  "contentType": "image/png",
  "sizeBytes": 12345
}
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `contentType` | string | 是 | 图片 MIME 类型 |
| `sizeBytes` | number | 否 | 声明大小；超过上限时拒绝 |
| `filename` | string | 否 | 当前实现不使用该字段生成对象名称 |

成功返回 **201**，以下为示意响应：

```json
{
  "key": "i/2026/10/14/0011223344556677.png",
  "method": "PUT",
  "uploadUrl": "https://<account>.r2.cloudflarestorage.com/image-bed/i/2026/10/14/0011223344556677.png?<signature>",
  "expiresAt": "2026-10-14T12:05:00.000Z",
  "headers": {
    "Content-Type": "image/png"
  },
  "maxSizeBytes": 26214400,
  "publicUrl": "https://img.angoren.com/i/2026/10/14/0011223344556677.png"
}
```

此步骤仅签发地址，尚未写入图片。`expiresAt` 是上传地址的过期时间，不是公开图片链接的过期时间。

## 2. 直传图片到 R2

向返回的 `uploadUrl` 发送 **PUT**，请求体为图片原始字节，携带响应里的 `headers`。不要向 R2 发送 Worker 调用令牌。

```bash
curl --fail-with-body -X PUT "$UPLOAD_URL" \
  -H "Content-Type: image/png" \
  --data-binary @cover.png
```

成功返回 **200**。签名地址过期后需重新申请上传地址。

## 3. 校验上传内容

```http
POST /v1/files/{key}/commit?delete=true
Authorization: Bearer <TOKEN>
```

无需请求体。`delete=true` 表示校验失败时删除对象；省略时保留对象。

成功返回 **200**：

```json
{
  "key": "i/2026/10/14/0011223344556677.png",
  "ok": true,
  "violations": [],
  "size": 12345,
  "uploaded": "2026-10-14T12:01:00.000Z",
  "contentType": "image/png"
}
```

校验失败返回 **422**：

```json
{
  "key": "i/2026/10/14/0011223344556677.png",
  "ok": false,
  "violations": [
    "content is not a recognized image but key declares image/png"
  ],
  "deleted": true
}
```

对象不存在返回 **404**。校验检查实际大小与前 16 字节的文件头，判断内容类型是否与 key 扩展名一致，不会完整解码图片。

预签名 PUT 本身不强制限制实际大小或内容类型，因此客户端应在上传后调用此接口。公开对象在校验前也可能被访问，此接口不会将对象从私有状态切换为公开状态。

## 4. 获取图片地址

```http
GET /v1/files/{key}/url
Authorization: Bearer <TOKEN>
```

对象存在时返回 **200**：

```json
{
  "key": "i/2026/10/14/0011223344556677.png",
  "url": "https://img.angoren.com/i/2026/10/14/0011223344556677.png",
  "expiresAt": null
}
```

对象不存在返回 **404**。

当前公开域名模式下，`expiresAt` 为 `null`，可直接使用返回地址：

```markdown
![图片](https://img.angoren.com/i/2026/10/14/0011223344556677.png)
```

若以后将 `PUBLIC_BASE_URL` 设为空，此接口改为返回临时预签名 GET 地址，`expiresAt` 为实际过期时间。

## 5. 查询文件列表

```http
GET /v1/files?limit=50&cursor=<cursor>
Authorization: Bearer <TOKEN>
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `limit` | 否 | 默认 50，有效范围 1–500；超出范围会截取到边界值 |
| `cursor` | 否 | 上一页返回的游标；首次请求省略 |

成功返回 **200**：

```json
{
  "files": [
    {
      "key": "i/2026/10/14/0011223344556677.png",
      "size": 12345,
      "uploaded": "2026-10-14T12:01:00.000Z"
    }
  ],
  "truncated": false,
  "cursor": null
}
```

当 `truncated=true` 时，将返回的 `cursor` 作为下一页参数，并进行 URL 编码。文件列表不包含图片 URL，可通过 `key` 拼接公开域名或调用获取地址接口。

## 6. 删除文件

```http
DELETE /v1/files/{key}
Authorization: Bearer <TOKEN>
```

成功返回 **200**：

```json
{
  "key": "i/2026/10/14/0011223344556677.png",
  "deleted": true
}
```

对象不存在返回 **404**。该操作直接删除 R2 对象。若配置了 CDN 缓存，已经缓存的图片可能继续可见至缓存失效或被清除。

## 7. 健康检查

```http
GET /health
```

无需鉴权。成功返回 **200**，纯文本响应：

```text
ok
```

此接口只确认 Worker 可响应，不检查 R2 凭据或桶访问能力。

## 完整上传示例

需要 `curl`（支持 `--fail-with-body`）和 `jq`。预先将调用令牌设置为环境变量 `TOKEN`。

```bash
set -euo pipefail

API="https://image-host-worker.jgr-great.workers.dev"
FILE="cover.png"
: "${TOKEN:?Set TOKEN to a Worker API bearer token}"

# Request a presigned upload URL.
RESPONSE=$(curl --fail-with-body -sS "$API/v1/uploads" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"contentType":"image/png"}')

KEY=$(printf '%s' "$RESPONSE" | jq -er '.key')
UPLOAD_URL=$(printf '%s' "$RESPONSE" | jq -er '.uploadUrl')
CONTENT_TYPE=$(printf '%s' "$RESPONSE" | jq -er '.headers["Content-Type"]')

# Upload the raw image bytes directly to R2.
curl --fail-with-body -sS -X PUT "$UPLOAD_URL" \
  -H "Content-Type: $CONTENT_TYPE" \
  --data-binary @"$FILE"

# Validate the uploaded object and delete it on violations.
curl --fail-with-body -sS -X POST \
  "$API/v1/files/$KEY/commit?delete=true" \
  -H "Authorization: Bearer $TOKEN"

# Print the permanent image URL.
curl --fail-with-body -sS "$API/v1/files/$KEY/url" \
  -H "Authorization: Bearer $TOKEN" |
  jq -er '.url'
```

## 错误响应

常见响应：

```json
{"error":"invalid or missing bearer token"}
```

| 状态码 | 说明 |
| --- | --- |
| 400 | 无法解析 JSON 或缺少 `contentType` |
| 401 | 调用令牌缺失或无效 |
| 404 | 对象或接口不存在 |
| 413 | 声明大小超过上限 |
| 415 | 图片类型不受支持 |
| 422 | 上传后校验失败，响应包含 `violations` 和 `deleted` |
| 500 | 配置缺失、对象 key 碰撞或内部错误 |

内部错误响应可能包含 `detail` 字段。直传 PUT 和公开图片 GET 由 R2 处理，不使用 Worker 的 JSON 错误格式。

## 浏览器接入

Worker API 允许跨域请求，支持 `Authorization` 和 `Content-Type` 请求头。

浏览器向 R2 预签名地址发送 PUT 时，还需要单独配置 `image-bed` 桶的 CORS，允许应用来源、PUT 方法和 `Content-Type` 请求头。若使用 `fetch` 读取图片，也需相应配置 GET 的 CORS。Worker API 的 CORS 不覆盖 R2 直传端点。

## 图床工具兼容性

当前 API 要求工具执行 JSON 请求、预签名 PUT 和上传后校验。只支持“发送 multipart 图片并从一次响应提取 URL”的工具需要额外的适配接口或插件，不能直接将 `/v1/uploads` 当作文件上传地址。
