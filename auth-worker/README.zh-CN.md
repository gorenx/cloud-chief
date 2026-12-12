# Cloud Chief Auth Worker

[English](README.md) | 简体中文

基于 Better Auth、Cloudflare Worker 和 D1 的认证服务，提供邮箱密码登录、会话 Cookie、JWT/JWKS、OAuth Provider，以及可选的 Google/GitHub 社交登录。

## 本地启动

```bash
pnpm install
pnpm --filter cloud-chief-auth-worker run db:create
pnpm --filter cloud-chief-auth-worker run db:migrate:local
pnpm --filter cloud-chief-auth-worker dev
```

将 D1 `database_id` 写入 `auth-worker/wrangler.toml`，并把 `BETTER_AUTH_SECRET` 放入本地 `.dev.vars` 或生产 Worker Secret。默认本地地址为 `http://localhost:8790`。

Web 应用通过 `/api/auth/*` 完成注册、登录、登出和 token 获取；跨域 Cookie 请求必须使用 `credentials: "include"`。其他服务可通过 `/api/auth/jwks` 验证签发的 JWT。

生产部署前应配置可信来源、OAuth redirect URI、强随机密钥，并执行远端 D1 migration。完整端点、集成示例和部署验证记录见 [API 文档](../doc/auth-worker-api.zh-CN.md)。

## 账户前端与审查修复

账户页位于独立 [web](web/README.md)，采用 React／Vite／Radix Themes，使用 Workers Static Assets 与 Auth API 同域部署。登录、改密与邮箱恢复均复用 Better Auth。修改密码和密码重置均将密码写入、普通会话删除、OAuth 长期 refresh 授权撤销合并为一笔 D1 事务，成功后清除登录 Cookie 并返回登录页；已有 JWT 保持原有效期。

审查版新增 `0002_rate_limit.sql`、`0003_oauth_revocations.sql`，用于持久限流及恢复撤销检查点。`pnpm --filter cloud-chief-auth-worker deploy` 会先构建、应用生产迁移，再部署 Worker。当前修复的本地验证与是否已部署，以[英文验收记录](README.md#review-verification--2026-11-05)为准。

## 创作桌面 Google 登录

Google Web OAuth 客户端在本 Worker 中配置。Google Cloud 登记当前认证域名的 HTTPS 回调 `/api/auth/callback/google`。桌面使用系统浏览器、S256 和一次性交接码获取独立会话。图床和本地 Go 分别使用普通资源令牌与专用桌面令牌。桌面令牌签发端点只接收已验证的 Bearer 会话，严格 OAuth 模式关闭此端点。[协议标识](contracts/creation-desktop.ts) · [隔离验收](test/desktop-sign-in.test.ts)

生产 Worker 通过 Secret 绑定读取 `GOOGLE_CLIENT_ID` 与 `GOOGLE_CLIENT_SECRET`。在目标 Worker 配置两者后启用 Google 浏览器流程。

遇到 `account_not_linked` 时，可用原方式登录 Impact 账户页，点击「关联 Google」并选择同邮箱的 Google 账号。页面回读服务端关联记录后显示结果。实现提交 `d7655fd` 已通过 Worker/D1 和两项 Chrome 页面测试。生产版本 `5e864035-8a11-481b-9f9f-ecb9612266f2` 承接 100% 流量，真实账号关联和桌面唤回仍待账号所有者登录后验证。
