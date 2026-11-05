import { defineConfig } from "vitest/config";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers";
export default defineConfig(async () => ({
  test: { include: ["test/**/*.test.ts"] },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          AUTH_BASE_URL: "https://auth.test",
          AUTH_JWT_ISSUER: "https://auth.test",
          AUTH_JWT_AUDIENCE: "https://auth.test",
          AUTH_JWKS_URL: "https://auth.test/api/auth/jwks",
          PUBLISHER_SUBS: "publisher",
        },
      },
    }),
  ],
}));
