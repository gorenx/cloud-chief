# Auth Worker API

基于 `auth-worker/src` 和已安装的 Better Auth 1.6.23 / OAuth Provider 1.6.23 编写。

## 地址与认证方式

- 生产地址：`https://auth.angoren.com`
- Workers 地址：`https://cloud-chief-auth-worker.jgr-great.workers.dev`
- 本地地址：`http://localhost:8790`
- Better Auth API 前缀：`/api/auth`

建议客户端固定使用生产地址。当前配置会根据实际请求来源推导公网地址，因此不同域名签发的 JWT issuer 不同，不应混用。

| 凭证 | 获取方式 | 用途 |
| --- | --- | --- |
| 会话 Cookie | 邮箱注册或登录响应的 `Set-Cookie` | 会话接口、JWT 换取、OAuth 客户端管理与授权 |
| 会话 token | 注册或登录 JSON 的 `token`，或 `set-auth-token` 响应头 | `Authorization: Bearer <session-token>` 访问会话接口；这是不透明会话凭证 |
| 普通 JWT | `GET /api/auth/token` 的 `token` | `/api/protected/jwt`；EdDSA 签名，默认有效期 15 分钟 |
| OAuth token | `POST /api/auth/oauth2/token` | OAuth userinfo、第三方资源服务；使用发现文档的 issuer 和目标资源的 audience 规则 |

会话 token、普通 JWT 和 OAuth token 不能互相替代。登出撤销会话，不会立即使已签发的普通 JWT 失效；普通 JWT 在到期前仍可通过签名校验。

除 OAuth 表单接口外，POST 请求使用 `Content-Type: application/json`。浏览器使用 Cookie 时需设置 `credentials: "include"`；跨域来源还必须在 `TRUSTED_ORIGINS` 或 `FRONTEND_URL` 中。`credentials` 不会绕过 Cookie 的 SameSite、Secure 或浏览器第三方 Cookie 限制，任意跨站前端不能仅靠此选项保证登录可用。

## 端点概览

| 方法 | 路径 | 认证 / 返回 |
| --- | --- | --- |
| GET | `/` | 服务信息和端点索引 |
| GET | `/health` | `200`，纯文本 `ok`；不检查数据库健康 |
| GET | `/sign-in`、`/sign-up` | 内置登录、注册页 |
| GET | `/consent` | OAuth 授权页；未登录时跳转登录 |
| POST | `/api/auth/sign-up/email` | 注册并建立会话 |
| POST | `/api/auth/sign-in/email` | 登录并建立会话 |
| POST | `/api/auth/sign-out` | 撤销当前会话 |
| POST | `/api/auth/revoke-sessions` | 登录后撤销该用户全部会话 |
| GET | `/api/auth/get-session` | Better Auth 原始会话对象，未登录返回 `null` |
| GET | `/api/session` | Worker 包装的会话状态 |
| GET | `/api/protected/session` | 会话保护示例接口 |
| GET | `/api/auth/token` | 有效会话换取普通 JWT |
| GET | `/api/auth/jwks` | 公共签名密钥集合 |
| GET | `/api/protected/jwt` | 普通 JWT 保护示例接口 |
| GET | `/api/auth/.well-known/openid-configuration` | OIDC 发现文档 |
| GET | `/.well-known/openid-configuration` | 上述发现文档的兼容入口 |
| GET | `/.well-known/oauth-authorization-server/api/auth` | OAuth 授权服务器发现文档 |
| GET | `/api/auth/oauth2/authorize` | OAuth 授权入口 |
| POST | `/api/auth/oauth2/consent` | 会话 + 签名授权参数 |
| POST | `/api/auth/oauth2/register` | 动态注册 OAuth 客户端；当前配置要求会话 |
| POST | `/api/auth/oauth2/delete-client` | 登录用户删除自己拥有的客户端 |
| POST | `/api/auth/oauth2/token` | 授权码或 refresh token 换取令牌 |
| GET | `/api/auth/oauth2/userinfo` | OAuth access token |
| POST | `/api/auth/oauth2/introspect` | 按客户端认证策略检查令牌状态 |
| POST | `/api/auth/oauth2/revoke` | 按客户端认证策略撤销令牌 |

表格覆盖应用常用接口；`/api/auth/*` 还转发 Better Auth 插件提供的其他接口。

## 邮箱注册、登录与登出

### 注册

```http
POST /api/auth/sign-up/email
Content-Type: application/json
Origin: https://auth.angoren.com

{"name":"Alice","email":"alice@example.com","password":"replace-with-a-strong-password"}
```

`name`、`email`、`password` 必填；密码默认至少 8 个字符。可选 `callbackURL` 必须通过可信来源检查。成功响应为 `200`，设置会话 Cookie，并返回：

```json
{"token":"<session-token>","user":{"id":"<user-id>","name":"Alice","email":"alice@example.com","emailVerified":false}}
```

示例省略 `user` 的时间戳、头像等附加字段。目前未配置邮件验证、找回密码邮件发送，也未强制邮箱验证；注册成功不代表邮箱归属已验证。

### 登录

```http
POST /api/auth/sign-in/email
Content-Type: application/json
Origin: https://auth.angoren.com

{"email":"alice@example.com","password":"replace-with-a-strong-password","rememberMe":true}
```

成功返回 `200`、会话 Cookie 和 `token`、`user`、跳转相关字段。OAuth 流程中额外携带 `oauth_query`，响应可能包含后续授权页 `url`，应跟随该地址。

### 浏览器调用

```js
const base = "https://auth.angoren.com";
await fetch(`${base}/api/auth/sign-in/email`, {
  method: "POST",
  credentials: "include",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email, password }),
});
const session = await fetch(`${base}/api/session`, {
  credentials: "include",
}).then(response => response.json());
```

部署前将实际应用来源配置到可信来源列表。当前仓库默认应用来源是 `http://localhost:5173`，生产应用域名需要另行配置。

### 登出

```http
POST /api/auth/sign-out
Content-Type: application/json
Cookie: <session-cookie>
Origin: https://auth.angoren.com

{}
```

成功返回 `{"success":true}` 并清除当前 Cookie。`POST /api/auth/revoke-sessions` 使用相同会话认证和空 JSON 请求体，撤销该用户的全部会话。

## 会话与 JWT

### 当前会话

`GET /api/session` 支持 Cookie 或会话 token 的 Bearer 认证。未登录也返回 `200`：

```json
{"authenticated":false,"session":null}
```

登录后：

```json
{"authenticated":true,"session":{"user":{"id":"<user-id>","email":"alice@example.com"},"session":{"id":"<session-id>","userId":"<user-id>","expiresAt":"<timestamp>"}}}
```

示例省略附加字段。`GET /api/protected/session` 未登录返回 `401`，成功返回 `{"ok":true,"auth":"better-auth-session","user":{...}}`。

### 换取普通 JWT

```http
GET /api/auth/token
Cookie: <session-cookie>
```

响应：`{"token":"<jwt>"}`。当 `OAUTH_STRICT=true` 时此接口关闭，并禁用会话响应自动附带 JWT 的行为。

```http
GET /api/protected/jwt
Authorization: Bearer <jwt>
```

响应：`{"ok":true,"auth":"jwt","payload":{...}}`。当前普通 JWT 的 `iss` 和 `aud` 都是生产地址 `https://auth.angoren.com`，`sub` 为用户 ID。Worker 直接读取绑定 D1 的公钥验签，外部服务则请求 JWKS：

```js
import { createRemoteJWKSet, jwtVerify } from "jose";

const issuer = "https://auth.angoren.com";
const keys = createRemoteJWKSet(new URL(`${issuer}/api/auth/jwks`));
const { payload } = await jwtVerify(token, keys, {
  issuer,
  audience: issuer,
});
```

验签方必须校验签名、有效期、issuer 和自身期望的 audience。OAuth ID token 的 issuer 是 `https://auth.angoren.com/api/auth`，audience 是客户端 ID，与普通 JWT 的规则不同。

## OAuth / OIDC 授权码流程

发现文档是客户端获取端点和协议能力的依据：

```bash
curl https://auth.angoren.com/api/auth/.well-known/openid-configuration
```

### 1. 注册客户端

登录后调用：

```http
POST /api/auth/oauth2/register
Content-Type: application/json
Cookie: <session-cookie>
Origin: https://auth.angoren.com

{
  "client_name":"My App",
  "redirect_uris":["http://localhost:9876/callback"],
  "token_endpoint_auth_method":"none",
  "grant_types":["authorization_code","refresh_token"],
  "response_types":["code"],
  "scope":"openid profile email offline_access"
}
```

当前版本成功返回 `200`，包含 `client_id`、`redirect_uris` 等元数据。以上为公共客户端，使用 PKCE，不保存 client secret。生产回调使用 HTTPS 并精确登记 URI。

删除自己拥有的客户端：`POST /api/auth/oauth2/delete-client`，JSON 请求体 `{"client_id":"<client-id>"}`，携带会话和可信 Origin。

### 2. 发起授权

生成随机 `code_verifier`，计算 `BASE64URL(SHA256(code_verifier))` 得到 `code_challenge`，保存 verifier 和随机 `state` 后跳转：

```text
https://auth.angoren.com/api/auth/oauth2/authorize
  ?response_type=code
  &client_id=<client-id>
  &redirect_uri=http%3A%2F%2Flocalhost%3A9876%2Fcallback
  &scope=openid%20profile%20email%20offline_access
  &state=<random-state>
  &code_challenge=<challenge>
  &code_challenge_method=S256
```

将上述各行拼接为一个 URL。浏览器导航会跳转内置登录/授权页；fetch 调用可能得到 `{"redirect":true,"url":"..."}`。授权成功回调包含 `code`、`state` 和 `iss`；客户端必须核对 state 与 issuer。

自建登录或同意授权页时，需要保留授权入口生成的签名查询参数，包括 `sig`、`exp`、`ba_iat` 和重复的 `ba_param`。按照 `ba_param` 列出的参数名保留原始值，将序列化查询串作为 `oauth_query` 传入登录/注册或 consent 接口。不要只发送 `client_id`、`scope`、`state`，也不要自行生成签名。

同意授权：

```http
POST /api/auth/oauth2/consent
Content-Type: application/json
Cookie: <session-cookie>
Origin: https://auth.angoren.com

{"accept":true,"oauth_query":"<signed-query-string>"}
```

可选 `scope` 限定为原请求范围的子集；`accept:false` 拒绝授权。响应的 `url` 指向后续流程或客户端回调。

### 3. 换取令牌

```bash
curl https://auth.angoren.com/api/auth/oauth2/token \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data-urlencode 'grant_type=authorization_code' \
  --data-urlencode 'client_id=<client-id>' \
  --data-urlencode 'code=<authorization-code>' \
  --data-urlencode 'code_verifier=<saved-verifier>' \
  --data-urlencode 'redirect_uri=http://localhost:9876/callback'
```

响应包含 `access_token`、`token_type`、`expires_in`、`scope`；请求 `openid` 可获得 `id_token`，允许离线访问时可获得 `refresh_token`。授权码只能使用一次。机密客户端另按登记的 `token_endpoint_auth_method` 认证。

### 4. 用户信息、刷新与撤销

```http
GET /api/auth/oauth2/userinfo
Authorization: Bearer <oauth-access-token>
```

根据授权 scope 返回 `sub`、邮箱、名称等信息。

刷新：`POST /api/auth/oauth2/token`，表单包含 `grant_type=refresh_token`、`client_id` 和 `refresh_token`。保存本次响应的新 refresh token，避免继续使用已轮换的旧 token。

撤销：`POST /api/auth/oauth2/revoke`，表单包含 `client_id`、`token`，可选 `token_type_hint`。成功为 `200`，响应体可能为空，不应无条件解析 JSON。

检查令牌：`POST /api/auth/oauth2/introspect`，表单包含 `client_id`、`token`，机密客户端还需客户端认证；返回 `active` 等令牌状态。此接口列于插件和发现文档，本次未单独进行线上验收。

## 社交登录与边界

Google/GitHub 仅在 client ID 和对应 secret 都配置时启用。当前线上 client ID 为空，因此未启用，也未执行真实第三方登录测试。启用后通过 `POST /api/auth/sign-in/social` 发起，JSON 指定 `provider` 和可信 `callbackURL`，并在提供商处登记 `/api/auth/callback/google` 或 `/api/auth/callback/github`。

本 Worker 提供认证与 OAuth 服务。将用户映射到其他 Worker 的权限、订阅、配额仍需调用方配置；部署本服务不会自动修改其他服务的 JWT 信任规则。

## 错误与 CORS

Worker 自定义接口使用：

```json
{"error":"unauthorized","detail":"missing or invalid Better Auth session"}
```

| 状态 | 场景 |
| --- | --- |
| 401 | 会话缺失、JWT 无效、授权码已被使用等 |
| 400 | 参数错误、无效/已撤销 refresh token 等 |
| 403 | 不可信 Origin 或 callbackURL |
| 404 | 未知路径或关闭的接口 |
| 429 | Better Auth 限流 |
| 500 | 服务内部错误；Worker 自定义错误只返回 `internal_error`，详细错误写入服务端日志 |

Better Auth 使用自己的 `code` / `message`，OAuth 接口使用 `error` / `error_description`，客户端应同时处理这些格式，并以实际 HTTP 状态为准。

CORS 允许可信 Origin 携带凭证，允许 `authorization`、`content-type` 请求头，暴露 `set-auth-token` 和 `set-auth-jwt` 响应头。不可信来源不会获得 `Access-Control-Allow-Origin`，写请求还会受到 Better Auth 的 Origin 检查。

## 部署与验证记录

2026-10-15 部署并验收，生产版本为 `31d22a87-6534-48be-9ce3-b7402af60dcc`。保留既有 D1、密钥及域名，未轮换生产密钥。

本地与 `https://auth.angoren.com` 均通过以下验证：

- 注册、登录、Cookie/Bearer 会话、登出、会话撤销及未认证请求拒绝。
- 普通 JWT 签发、外部 JWKS 验签及 Worker 内部 JWT 保护接口。
- OIDC 标准与兼容发现入口、OAuth 授权服务器发现入口。
- 可信来源 CORS 预检、不可信来源 CORS 与写请求拒绝。
- 内置页面脚本转义、外站跳转拦截、带查询参数的站内跳转。
- OAuth 公共客户端注册、PKCE、登录与授权页脚本、授权码换取令牌、授权码重放拒绝。
- ID token 验签、userinfo、refresh token 轮换与撤销后拒绝刷新。
- 测试客户端删除及测试用户全部会话撤销。

修复内容：Worker 内部 JWT 验签改为直接读取 D1 公钥；修复根路径 OIDC 发现入口；在登录、注册和授权页保留签名 OAuth 参数并处理后续跳转；修复页面跳转及脚本插值；自定义 500 响应不再暴露内部异常。

本次线上创建的测试用户 ID：`U9R3gA8HcveDm69I90snWrUD6zrcnZid`、`HqznEPBxrqxVN7rRfS57op0TL3fqlswi`。前者用于首次发现 JWT 验签问题，后者完成最终全链路测试。两者全部会话均已撤销；用户记录尚待具备 D1 管理权限时清理。

```bash
pnpm --filter cloud-chief-auth-worker typecheck
pnpm --filter cloud-chief-auth-worker run db:migrate:local
pnpm --filter cloud-chief-auth-worker dev
# 另一个终端；默认访问 http://localhost:8790
pnpm --filter cloud-chief-auth-worker test:smoke
# 在目标环境创建测试账号后验证完整流程
AUTH_BASE_URL=https://auth.angoren.com pnpm --filter cloud-chief-auth-worker test:smoke
```

测试脚本执行页面内联脚本并提交真实 HTTP 请求，覆盖页面参数转义和登录/授权逻辑；它不代替真实浏览器的布局或跨站 Cookie 验收。脚本会创建随机测试用户，结束时删除创建的 OAuth 客户端并撤销该用户全部会话，输出用户 ID 供数据库清理。用户和密码哈希记录仍保留，不输出明文密码或令牌。

部署前通常执行 `db:migrate:remote`。本次现有 Cloudflare API token 对 D1 管理 API 返回 `7403` / `10000`，因此未执行远端迁移或直接清理用户行；现有远端表结构通过实际认证流程验证。需要数据库管理操作时，为部署凭证补充目标账户的 D1 权限。

参考：[Better Auth OAuth Provider 文档](https://better-auth.com/docs/1.6/plugins/oauth-provider)。接口参数和状态以本仓库安装版本及实际测试为准。
