# 图床 API 文档

API 地址：`https://image-host-worker.jgr-great.workers.dev`

公开图片地址：`https://img.angoren.com`

本文描述当前仓库实现。新增 JWT 和续期功能已通过本地测试及部署构建检查，尚未部署到线上。上传流程为：申请预签名地址 → 直传图片到 R2 → 校验图片 → 使用公开图片链接。当前没有接收 `multipart/form-data` 的单次上传接口。

## 鉴权与限制

所有 `/v1/*` 接口需要请求头：

```http
Authorization: Bearer <TOKEN>
```

支持两种凭证，沿用相同的 Bearer 请求头：

| 认证方式 | 来源 | 权限 |
| --- | --- | --- |
| Worker token | Secret `AUTH_TOKENS` 中逗号分隔的静态令牌 | 保留原有全桶列表、读地址、commit、删除和上传能力；用于可信服务端或管理工具 |
| 短期用户 JWT | auth-worker 的 `GET /api/auth/token` | 根据 `sub` 隔离，只能签发自己的上传地址，查询、校验、删除自己的文件 |

不要将 Worker token 放进不可信客户端。Cloudflare API Token、R2 密钥、Better Auth 不透明会话 token、OAuth access token 都不能直接当作图床用户 JWT。

### token、上传地址、文件 key 的区别

- **认证 token**：证明调用者身份。未过期的 JWT 或有效 Worker token 可以复用于多个文件，无需每上传一个文件就重新登录或换 token。
- **上传地址 `uploadUrl`**：允许向指定 R2 对象执行 PUT，默认 5 分钟有效。每个新文件申请一个地址。
- **文件 `key`**：对象路径，不是认证密钥。上传地址过期后，可以保持 key 不变重新申请上传地址。

短期 JWT 由 auth-worker 负责签发、更新；图床续期接口只续期上传地址。JWT 已过期时，先使用有效登录会话从 auth-worker 获取新的 JWT，再提交续期请求。普通 JWT 默认有效期 15 分钟；本 Worker 校验签名、issuer、audience、`sub`、`iat`、`exp` 和时间有效性，不通过共享 auth-worker 密钥来验签。

### JWT 配置

```toml
[vars]
AUTH_JWT_ISSUER = "https://auth.angoren.com"
AUTH_JWT_AUDIENCE = "https://auth.angoren.com"
AUTH_JWKS_URL = "https://auth.angoren.com/api/auth/jwks"
```

以上为 auth-worker 普通 JWT 的 issuer/audience；不要换成 OAuth 发现文档中的 `/api/auth` issuer。三个配置均存在才启用 JWT，算法限定为 EdDSA。JWKS 地址仅来自部署配置，不能由 token 指定。公钥缓存在 Worker 实例内，按 JOSE 的缓存及刷新机制获取；首次请求或密钥轮换时需要能够访问 JWKS。JWT 配置缺失或 JWKS 不可用时拒绝无法验证的 JWT，Worker token 仍可独立使用。

### 文件归属

Worker token 上传的 key 保持 `i/YYYY/MM/DD/<random>.<ext>`；JWT 用户上传的 key 为 `u/<SHA256(sub)>/i/YYYY/MM/DD/<random>.<ext>`。SHA256 使用原始用户 ID 的 UTF-8 字节，输出 64 位小写十六进制。

JWT 的文件列表在 R2 查询时使用自己的前缀，获取地址、commit、删除及续期都先检查归属；访问其他用户或旧版公共管理路径返回 `404`。已有旧文件保留 Worker token 管理权限，不自动分配给某个用户。Worker token 可管理包含用户目录在内的全桶文件。

这是控制面权限隔离；公开图片域名仍然允许任何持有图片链接的人读取图片。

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
| POST | `/v1/uploads` | 为新文件申请上传地址 |
| POST | `/v1/uploads/{key}/renew` | 为同一 key 重新签发上传地址 |
| GET | `/v1/files` | 分页查询文件 |
| GET | `/v1/files/{key}/url` | 获取图片地址 |
| POST | `/v1/files/{key}/commit` | 校验上传内容 |
| DELETE | `/v1/files/{key}` | 删除文件 |

`{key}` 使用完整对象路径，保留其中的 `/`，例如 `i/2026/10/14/0011223344556677.png`。服务生成的 key 使用 UTC 日期及随机名称；JWT 用户还带有上述用户前缀。示例采用 Worker token 的旧版路径，JWT 请求请直接使用响应返回的完整 key。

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
| `sizeBytes` | number | 否 | 非负安全整数；超过上限时拒绝 |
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

## 上传地址续期

```http
POST /v1/uploads/{key}/renew
Authorization: Bearer <WORKER_TOKEN_OR_USER_JWT>
```

无需请求体，也不需要提交旧上传地址。`{key}` 使用首次申请返回的完整 key；可以在旧地址到期前或到期后续期。JWT 用户必须属于同一个用户，允许使用该用户新签发的 JWT；Worker token 保留全桶管理能力。

成功返回 **200**，字段与申请上传地址相同：`key` 保持不变，`uploadUrl` 和 `expiresAt` 根据当前时间与 `PRESIGN_TTL_SECONDS` 重新计算。客户端替换旧 URL，继续向新 URL PUT 原文件，不需要重新生成 key。

```bash
curl --fail-with-body -sS -X POST "$API/v1/uploads/$KEY/renew" \
  -H "Authorization: Bearer $TOKEN"
```

| 状态 | 含义及处理 |
| --- | --- |
| 200 | 已重新签发；使用新地址上传 |
| 400 | key 不符合服务生成的路径格式 |
| 401 | 认证 token 无效或过期；先更新认证凭证 |
| 404 | 当前 JWT 无权操作这个 key |
| 409 | key 已有对象；不要重传，调用 commit 检查已上传对象 |
| 415 | key 对应的图片类型已被配置禁用 |

如果上次 PUT 超时，不确定是否上传成功，可以尝试续期：收到 `409` 后调用 commit；收到 `200` 后可向新地址重试。

本实现不保存待上传记录，依据当前身份、key 路径、类型白名单及目标不存在重新授权，未设置额外的“从首次申请起最多续期多久”限制。它不会续期 JWT，也不会延长公开图片的生命周期。

新地址不会撤销旧地址；旧地址在自身过期前仍可能被使用。续期时的存在性检查不是一次性上传保证，检查后仍存在并发上传窗口，已持有的有效 PUT 地址也可能覆盖同一对象。需要严格的一次性上传或校验后才公开时，需另行设计暂存和发布流程。

## 2. 直传图片到 R2

向返回的 `uploadUrl` 发送 **PUT**，请求体为图片原始字节，携带响应里的 `headers`。不要向 R2 发送 Worker 调用令牌。

```bash
curl --fail-with-body -X PUT "$UPLOAD_URL" \
  -H "Content-Type: image/png" \
  --data-binary @cover.png
```

成功返回 **200**。签名地址过期后可为同一 key 调用续期接口，再使用新地址上传。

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

当 `truncated=true` 时，将返回的 `cursor` 作为下一页参数，并进行 URL 编码。JWT 用户只能列出自己的前缀；Worker token 可列出整个桶。文件列表不包含图片 URL，可通过 `key` 拼接公开域名或调用获取地址接口。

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
| 400 | 无法解析 JSON、上传参数非法或续期 key 格式非法 |
| 401 | 调用令牌缺失或无效 |
| 404 | 对象/接口不存在，或当前用户无权访问 |
| 409 | 续期的 key 已有对象 |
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


## 验证与部署

```bash
pnpm --filter cloud-chief-image-host-worker typecheck
pnpm --filter cloud-chief-image-host-worker test
pnpm --filter cloud-chief-image-host-worker exec wrangler deploy --dry-run
# Publish after configuring the target bucket, secrets and JWT settings.
pnpm --filter cloud-chief-image-host-worker deploy
```

本次完成 37 项 Workers 运行时测试及类型、构建检查，包括真实 EdDSA 签名、JWT 时间与声明检查、JWKS 获取失败、Worker token 兼容、跨用户访问拒绝、分页列表隔离、续期和上传后拒绝续期。R2 binding 读写使用本地测试实例；JWKS 网络请求使用测试公钥响应。这些测试不代表新增功能已部署或已完成真实 R2 端到端验收。
