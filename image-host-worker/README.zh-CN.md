# cloud-chief-image-host-worker

[English](README.md) | 简体中文

基于 Cloudflare Worker + R2 的图床控制面。Worker 只做鉴权和签发短期预签名 URL；图片字节由客户端与 R2 直连传输，不经过 Worker。

客户端接入指南：[`../doc/image-host-worker.zh-CN.md`](../doc/image-host-worker.zh-CN.md)。

接口与认证说明：[API.zh-CN.md](API.zh-CN.md)，包含 Worker token、短期用户 JWT 和上传地址续期。

## 架构

```text
客户端 --1. POST /v1/uploads (Bearer token)--> Worker（控制面）
客户端 <--2. { key, uploadUrl，有效期 300 秒 }-- Worker
客户端 --3. PUT 字节流 ---------------------> R2（S3 端点，不经 Worker）
客户端 --4. GET /v1/files/:key/url ---------> Worker
客户端 <--5. 短期下载 URL ------------------- Worker
客户端 --6. GET 字节流 ---------------------> R2
```

预签名 URL 采用 S3 SigV4 查询参数签名，走 R2 的 S3 API 端点（`https://<account_id>.r2.cloudflarestorage.com`，region 固定 `auto`）。签名实现零依赖，正确性由 botocore 生成的黄金向量测试保证（`test/presign.test.ts`）。

R2 预签名 URL 不支持自定义域，因此有两种服务模式：

- `PUBLIC_BASE_URL` 留空（私有模式）：每次下载都签发短期预签名 `GET` URL。
- `PUBLIC_BASE_URL` 填桶的自定义域（或 `r2.dev` 子域）：下载 URL 为永久公共直链，适合博客外链。

## 路由

| 路由 | 说明 |
| --- | --- |
| `GET /health` | 存活检查，无鉴权。 |
| `POST /v1/uploads` | 为新图片签发预签名 `PUT` URL。请求体：`{ filename?, contentType, sizeBytes? }`。 |
| `POST /v1/uploads/:key/renew` | 重新签发同一 key 的上传地址；需要有效认证，已有对象返回 409。 |
| `GET /v1/files` | 列出已存对象（`?limit=&cursor=`）。 |
| `GET /v1/files/:key/url` | 签发下载 URL（公共直链或预签名 `GET`）。 |
| `POST /v1/files/:key/commit` | 通过 R2 binding 校验实际上传大小与图片魔数；`?delete=true` 删除违规对象。 |
| `DELETE /v1/files/:key` | 删除对象。 |

`POST /v1/uploads` 会用 `ALLOWED_CONTENT_TYPES` 校验类型（svg 默认关闭：公共域下有存储型 XSS 风险）、用 `MAX_UPLOAD_BYTES` 校验声明大小。预签名 `PUT` 本身无法在服务端强制这两点，上传后应调用 `commit` 核查实际对象，并可删除违规内容。

## 配置

1. 创建 R2 桶，把桶名写进 `wrangler.toml`（`R2_BUCKET` 与 `[[r2_buckets]]`）。
2. 创建 R2 API Token（Dashboard → R2 → Manage R2 API Tokens，权限 **Object Read & Write**），得到 Access Key ID 和 Secret Access Key。
3. 注入 secrets：

```bash
npx wrangler secret put AUTH_TOKENS          # 服务端管理用 Worker token，逗号分隔
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
```

4. 可选公共模式：给桶绑定自定义域（或启用 `r2.dev` 子域），把地址填进 `wrangler.toml` 的 `PUBLIC_BASE_URL`。
5. 部署：`pnpm deploy`。

### 浏览器直传（桶 CORS）

浏览器直接对 R2 S3 端点发起 `PUT`/`GET` 需要给桶配置 CORS（`<img>` 标签展示不需要）：

```bash
AWS_ACCESS_KEY_ID=<key> AWS_SECRET_ACCESS_KEY=<secret> \
aws s3api put-bucket-cors \
  --bucket <桶名> \
  --endpoint-url "https://<account_id>.r2.cloudflarestorage.com" \
  --cors-configuration '{"CORSRules":[{"AllowedOrigins":["https://your-app.example.com"],"AllowedMethods":["PUT","GET"],"AllowedHeaders":["content-type"],"MaxAgeSeconds":3600}]}'
```

## 开发与部署

```bash
cp .dev.vars.example .dev.vars
pnpm install
pnpm dev        # http://127.0.0.1:8791
pnpm test
pnpm deploy
```

对运行中的 Worker 跑一遍完整链路（鉴权 → 签发 → 直传 → commit → 下载 → 列表 → 删除）：`bash scripts/e2e.sh`。

## 安全说明

- `AUTH_TOKENS` 中的 Worker token 保留全桶管理能力，仅用于可信服务端。普通客户端使用 auth-worker 的短期用户 JWT，权限限于自己的 `u/<SHA256(sub)>/` 目录。JWT 需同时配置 `AUTH_JWT_ISSUER`、`AUTH_JWT_AUDIENCE`、`AUTH_JWKS_URL`。
- 预签名 URL 本身就是凭证：持有者在有效期内可上传/下载。保持 TTL 短（默认 300 秒），全程 HTTPS。
- 签名只覆盖 `host` 头，客户端无需精确复现其他请求头；上传响应中的 `headers` 字段指明了应发送的头。
- Worker 不接触图片字节；`commit` 只读取前 16 字节做魔数嗅探。
