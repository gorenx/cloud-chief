import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          // 测试注入的令牌与 R2 凭证（优先于 .dev.vars / wrangler.toml）。
          PUBLIC_BASE_URL: "",
          AUTH_JWT_ISSUER: "https://auth.test",
          AUTH_JWT_AUDIENCE: "https://auth.test",
          AUTH_JWKS_URL: "https://auth.test/api/auth/jwks",
          AUTH_TOKENS: "test-token-1, test-token-2",
          R2_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
          R2_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        },
      },
    }),
  ],
});
