import {
  OAuthGrants,
  hashOAuthToken,
  oauthRecoveryGuard,
} from "./oauth-grants";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { getAdapter } from "better-auth/db/adapter";
import { passwordCredentials } from "./password-credentials";
import { requestPolicy, resetEndpoint } from "./request-policy";
import { electron } from "@better-auth/electron";
import { creationDesktop } from "../contracts/creation-desktop";
import { bearer, jwt } from "better-auth/plugins";
import { createLocalJWKSet, jwtVerify } from "jose";
import { baseURL, isEnabled, trustedOrigins } from "./config";
import { problem } from "./http";
import type { AppContext, AuthSession, Env } from "./types";
import { passwordPolicy, recoveryPolicy } from "../contracts/passwords";
import { recoveryEnabled, sendRecoveryMail } from "./recovery-mail";

export async function createAuth(
  env: Env,
  request: Request,
  execution?: Pick<ExecutionContext, "waitUntil">,
) {
  const issuer = baseURL(env, request);
  const oauthStrict = isEnabled(env.OAUTH_STRICT);
  const grants = new OAuthGrants(env.DB);

  const options = {
    appName: env.APP_NAME?.trim() || "Auth Worker",
    baseURL: issuer,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    rateLimit: { enabled: true, storage: "database" },
    trustedOrigins: trustedOrigins(env, request),
    disabledPaths: [
      "/electron/init-oauth-proxy",
      "/electron/transfer-user",
      ...(oauthStrict ? ["/electron/token", "/token"] : []),
    ],
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      ...(execution
        ? {
            backgroundTasks: {
              handler: (task: Promise<unknown>) => execution.waitUntil(task),
            },
          }
        : {}),
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: passwordPolicy.minLength,
      maxPasswordLength: passwordPolicy.maxLength,
      resetPasswordTokenExpiresIn: recoveryPolicy.tokenSeconds,
      revokeSessionsOnPasswordReset: false,
      ...(recoveryEnabled(env)
        ? {
            sendResetPassword: async ({
              user,
              url,
              token,
            }: {
              user: { email: string };
              url: string;
              token: string;
            }) => {
              try {
                await sendRecoveryMail(env, request, user.email, url, token);
              } catch {
                console.error(
                  "Recovery email delivery could not be confirmed.",
                );
              }
            },
          }
        : {}),
    },
    socialProviders: socialProviders(env),
    plugins: [
      requestPolicy(),
      bearer(),
      ...(oauthStrict
        ? []
        : [
            electron({
              clientID: creationDesktop.clientID,
              disableOriginOverride: true,
            }),
          ]),
      jwt({
        disableSettingJwtHeader: oauthStrict,
        jwks: {
          jwksPath: "/jwks",
          keyPairConfig: {
            alg: "EdDSA",
            crv: "Ed25519",
          },
        },
      }),
      oauthProvider({
        storeTokens: { hash: hashOAuthToken },
        loginPage: "/sign-in",
        consentPage: "/consent",
        allowDynamicClientRegistration: true,
        allowPublicClientPrelogin: true,
      }),
      oauthRecoveryGuard(grants),
    ],
  } satisfies BetterAuthOptions;
  const adapter = passwordCredentials(
    await getAdapter(options),
    env.DB,
    new URL(request.url).pathname === `/api/auth${resetEndpoint}`,
  );
  return betterAuth({ ...options, database: () => adapter });
}

export async function sessionFromRequest(
  c: AppContext,
): Promise<AuthSession | null> {
  const auth = await createAuth(c.env, c.req.raw);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  return (session as AuthSession | null) ?? null;
}

export async function requireSession(c: AppContext, next: () => Promise<void>) {
  const session = await sessionFromRequest(c);
  if (!session) {
    return problem(
      401,
      "unauthorized",
      "missing or invalid Better Auth session",
    );
  }
  c.set("session", session);
  await next();
}

export async function requireJwt(c: AppContext, next: () => Promise<void>) {
  const payload = await verifyJwt(c);
  if (payload instanceof Response) return payload;
  c.set("jwtPayload", payload);
  await next();
}

function socialProviders(env: Env) {
  const providers: Record<string, { clientId: string; clientSecret: string }> =
    {};
  if (env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim()) {
    providers.google = {
      clientId: env.GOOGLE_CLIENT_ID.trim(),
      clientSecret: env.GOOGLE_CLIENT_SECRET.trim(),
    };
  }
  if (env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()) {
    providers.github = {
      clientId: env.GITHUB_CLIENT_ID.trim(),
      clientSecret: env.GITHUB_CLIENT_SECRET.trim(),
    };
  }
  return providers;
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

async function verifyJwt(
  c: AppContext,
): Promise<Record<string, unknown> | Response> {
  const token = bearerToken(c.req.raw);
  if (!token) return problem(401, "unauthorized", "missing bearer JWT");

  let publicKeys;
  try {
    publicKeys = await (await createAuth(c.env, c.req.raw)).api.getJwks();
  } catch {
    return problem(
      503,
      "auth_unavailable",
      "Authentication keys could not be loaded.",
    );
  }
  try {
    const issuer = baseURL(c.env, c.req.raw);
    const { payload } = await jwtVerify(token, createLocalJWKSet(publicKeys), {
      issuer,
      audience: issuer,
      algorithms: ["EdDSA"],
      requiredClaims: ["sub", "iat", "exp"],
    });
    return payload as Record<string, unknown>;
  } catch {
    return problem(
      401,
      "invalid_jwt",
      "The bearer token is invalid or expired.",
    );
  }
}
