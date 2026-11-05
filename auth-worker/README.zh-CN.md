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
