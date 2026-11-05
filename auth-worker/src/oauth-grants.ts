import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { defineRequestState } from "@better-auth/core/context";

type GrantGeneration = {
  userId: string;
  generation: number;
  revokedAt: number | null;
};
const issuance = defineRequestState<GrantGeneration | null>(() => null);
const tokenPath = "/oauth2/token";
// Matches the pinned OAuth provider's default format, including previously stored tokens.
export async function hashOAuthToken(token: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
  );
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
function invalidGrant() {
  return new APIError("BAD_REQUEST", {
    error: "invalid_grant",
    error_description: "The account password was reset. Sign in again.",
  });
}
export class OAuthGrants {
  constructor(private readonly db: D1Database) {}
  async readGeneration(userId: string): Promise<GrantGeneration> {
    const row = await this.db
      .prepare(
        "SELECT generation,revoked_at FROM oauth_revocations WHERE user_id=?",
      )
      .bind(userId)
      .first<{ generation: number; revoked_at: number }>();
    return {
      userId,
      generation: row?.generation ?? 0,
      revokedAt: row?.revoked_at ?? null,
    };
  }
  assertRefreshEligible(
    original: GrantGeneration,
    authenticationTime: unknown,
  ): void {
    const timestamp =
      authenticationTime instanceof Date
        ? authenticationTime.getTime()
        : typeof authenticationTime === "number"
          ? authenticationTime
          : typeof authenticationTime === "string"
            ? new Date(
                Number.isFinite(Number(authenticationTime))
                  ? Number(authenticationTime)
                  : authenticationTime,
              ).getTime()
            : NaN;
    if (
      original.revokedAt !== null &&
      (!Number.isFinite(timestamp) || timestamp <= original.revokedAt)
    )
      throw invalidGrant();
  }
  async revoke(userId: string): Promise<void> {
    const revokedAt = Date.now();
    await this.db.batch([
      this.db
        .prepare(
          "INSERT INTO oauth_revocations(user_id,generation,revoked_at) VALUES(?,1,?) ON CONFLICT(user_id) DO UPDATE SET generation=generation+1,revoked_at=MAX(oauth_revocations.revoked_at,excluded.revoked_at)",
        )
        .bind(userId, revokedAt),
      this.db
        .prepare(
          'UPDATE "oauthRefreshToken" SET revoked=? WHERE "userId"=? AND revoked IS NULL',
        )
        .bind(revokedAt, userId),
      this.db.prepare('DELETE FROM "session" WHERE "userId"=?').bind(userId),
    ]);
  }
  async finishIssuance(
    original: GrantGeneration,
    refreshToken?: string,
  ): Promise<void> {
    if (
      (await this.readGeneration(original.userId)).generation ===
      original.generation
    )
      return;
    if (refreshToken)
      await this.db
        .prepare('UPDATE "oauthRefreshToken" SET revoked=? WHERE token=?')
        .bind(Date.now(), await hashOAuthToken(refreshToken))
        .run();
    throw invalidGrant();
  }
}
export function oauthRecoveryGuard(grants: OAuthGrants) {
  return {
    id: "oauth-password-recovery" as const,
    hooks: {
      before: [
        {
          matcher: (context) => context.path === tokenPath,
          handler: createAuthMiddleware(async (context) => {
            const body = context.body;
            let userId: string | undefined;
            let authenticationTime: unknown;
            if (
              body?.grant_type === "refresh_token" &&
              typeof body.refresh_token === "string"
            ) {
              const token = await context.context.adapter.findOne<{
                userId: string;
                authTime?: Date;
              }>({
                model: "oauthRefreshToken",
                where: [
                  {
                    field: "token",
                    value: await hashOAuthToken(body.refresh_token),
                  },
                ],
              });
              userId = token?.userId;
              authenticationTime = token?.authTime;
            } else if (
              body?.grant_type === "authorization_code" &&
              typeof body.code === "string"
            ) {
              const verification =
                await context.context.internalAdapter.findVerificationValue(
                  await hashOAuthToken(body.code),
                );
              if (verification) {
                try {
                  const value = JSON.parse(verification.value);
                  if (typeof value?.userId === "string") userId = value.userId;
                } catch {
                  /* Native OAuth validation rejects malformed verification values. */
                }
              }
            }
            if (userId) {
              const original = await grants.readGeneration(userId);
              if (body?.grant_type === "refresh_token")
                grants.assertRefreshEligible(original, authenticationTime);
              await issuance.set(original);
            }
          }),
        },
      ],
      after: [
        {
          matcher: (context) => context.path === tokenPath,
          handler: createAuthMiddleware(async (context) => {
            const original = await issuance.get();
            if (!original) return;
            const raw = context.context.returned;
            const returned =
              raw instanceof Response && raw.ok
                ? await raw.clone().json()
                : raw;
            const token =
              returned &&
              typeof returned === "object" &&
              "refresh_token" in returned &&
              typeof returned.refresh_token === "string"
                ? returned.refresh_token
                : undefined;
            await grants.finishIssuance(original, token);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
