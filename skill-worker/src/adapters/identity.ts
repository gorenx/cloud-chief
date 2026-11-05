import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import type { Env } from "./environment";
import { insist, Problem } from "../http/problems";

export function sessionCookie(request: Request): string {
  return new URL(request.url).protocol === "https:"
    ? "__Host-skill_session"
    : "skill_session";
}
export function recoveryPageURL(env: Env): string {
  return new URL("/forgot-password", authBase(env)).href;
}
const authPaths = {
  signIn: "/api/auth/sign-in/email",
  token: "/api/auth/token",
  signOut: "/api/auth/sign-out",
} as const;
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
function authBase(env: Env) {
  let url: URL;
  try {
    url = new URL(env.AUTH_BASE_URL);
  } catch {
    throw new Problem(
      503,
      "auth_unavailable",
      "Configure the existing authentication service.",
      true,
    );
  }
  insist(
    url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)),
    503,
    "auth_configuration",
    "Authentication requires HTTPS outside local development.",
  );
  return url;
}
export function publishers(env: Env) {
  return new Set(
    (env.PUBLISHER_SUBS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}
export async function verifyUser(
  env: Env,
  token: string | null,
): Promise<{ subject: string; email: string | null }> {
  insist(
    token,
    401,
    "unauthorized",
    "Sign in with your existing account to continue.",
  );
  insist(
    env.AUTH_JWT_ISSUER && env.AUTH_JWT_AUDIENCE && env.AUTH_JWKS_URL,
    503,
    "auth_configuration",
    "Authentication is not configured.",
  );
  const base = authBase(env);
  let url: URL;
  try {
    url = new URL(env.AUTH_JWKS_URL);
  } catch {
    throw new Problem(
      503,
      "auth_configuration",
      "The authentication key URL is invalid.",
    );
  }
  insist(
    url.origin === base.origin,
    503,
    "auth_configuration",
    "The authentication key URL must belong to the configured Auth service.",
  );
  let keys = keySets.get(url.href);
  if (!keys) {
    keys = createRemoteJWKSet(url, { timeoutDuration: 5000 });
    keySets.set(url.href, keys);
  }
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: env.AUTH_JWT_ISSUER,
      audience: env.AUTH_JWT_AUDIENCE,
      algorithms: ["EdDSA"],
      requiredClaims: ["sub", "iat", "exp"],
    });
    insist(
      typeof payload.sub === "string" && payload.sub.trim(),
      401,
      "invalid_token",
      "The account token is invalid.",
    );
    return {
      subject: payload.sub,
      email: typeof payload.email === "string" ? payload.email : null,
    };
  } catch (error) {
    if (error instanceof Problem) throw error;
    if (
      !(
        error instanceof errors.JWTInvalid ||
        error instanceof errors.JOSENotSupported ||
        error instanceof errors.JWTExpired ||
        error instanceof errors.JWTClaimValidationFailed ||
        error instanceof errors.JWSSignatureVerificationFailed ||
        error instanceof errors.JWSInvalid ||
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JOSEAlgNotAllowed
      )
    )
      throw new Problem(
        503,
        "auth_unavailable",
        "The authentication service could not be reached. Retry later.",
        true,
      );
    throw new Problem(
      401,
      "invalid_token",
      "Your account token is invalid or expired. Sign in again.",
    );
  }
}
export async function authRequest(
  env: Env,
  path: keyof typeof authPaths,
  session: string | null,
  body?: unknown,
  clientIP?: string,
) {
  const url = new URL(authPaths[path], authBase(env));
  let response: Response;
  try {
    response = await fetch(url, {
      method: path === "token" ? "GET" : "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        ...(clientIP
          ? { "x-real-ip": clientIP, "cf-connecting-ip": clientIP }
          : {}),
        ...(session ? { authorization: `Bearer ${session}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Problem(
      503,
      "auth_unavailable",
      "The existing authentication service could not be reached.",
      true,
    );
  }
  if (response.status === 429) {
    const deadline =
      response.headers.get("retry-after") ??
      response.headers.get("x-retry-after");
    throw new Problem(
      429,
      "auth_rate_limited",
      "Too many authentication requests. Wait before trying again.",
      true,
      deadline && /^\d+$/.test(deadline) ? deadline : undefined,
    );
  }
  if (!response.ok)
    throw new Problem(
      response.status === 401 || response.status === 400 ? 401 : 503,
      response.status === 401 || response.status === 400
        ? "sign_in_failed"
        : "auth_unavailable",
      response.status === 401 || response.status === 400
        ? "The existing Auth service rejected the credentials or session."
        : "The existing Auth service is temporarily unavailable.",
      response.status >= 500,
    );
  return response;
}
export async function userFromSession(env: Env, session: string) {
  const response = await authRequest(env, "token", session);
  const result = (await response.json()) as { token?: string };
  return verifyUser(env, result.token ?? null);
}
