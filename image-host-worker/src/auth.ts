import { createRemoteJWKSet, jwtVerify } from "jose";
import { sha256Hex } from "./crypto";
import type { Env } from "./types";

export type Principal =
  | { kind: "worker" }
  | { kind: "user"; subject: string; prefix: string };

// Cache the configured issuer's public keys across requests, including key rotation.
let remoteKeys: { url: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

export function parseTokens(env: Env): string[] {
  return (env.AUTH_TOKENS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function bearerToken(header: string | undefined): string | null {
  const m = header?.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

export async function isAuthorized(header: string | undefined, env: Env): Promise<boolean> {
  const token = bearerToken(header);
  if (!token) return false;
  const supplied = await sha256Hex(token);
  for (const valid of parseTokens(env)) {
    if ((await sha256Hex(valid)) === supplied) return true;
  }
  return false;
}

export async function authenticate(
  header: string | undefined,
  env: Env,
): Promise<Principal | null> {
  const token = bearerToken(header);
  if (!token) return null;
  if (await isAuthorized(header, env)) return { kind: "worker" };

  const issuer = env.AUTH_JWT_ISSUER?.trim();
  const audience = env.AUTH_JWT_AUDIENCE?.trim();
  const url = env.AUTH_JWKS_URL?.trim();
  // JWT support is optional. Never derive the issuer or key URL from a caller's token.
  if (!issuer || !audience || !url) return null;

  try {
    if (remoteKeys?.url !== url) {
      remoteKeys = { url, keys: createRemoteJWKSet(new URL(url), { timeoutDuration: 5000 }) };
    }
    const { payload } = await jwtVerify(token, remoteKeys.keys, {
      issuer,
      audience,
      algorithms: ["EdDSA"],
      requiredClaims: ["sub", "iat", "exp"],
    });
    if (typeof payload.sub !== "string" || !payload.sub.trim()) return null;
    // Hash the subject to keep arbitrary identity strings out of object paths.
    return {
      kind: "user",
      subject: payload.sub,
      prefix: `u/${await sha256Hex(payload.sub)}/`,
    };
  } catch {
    return null;
  }
}

export function canAccessKey(principal: Principal, key: string): boolean {
  if (principal.kind === "worker") return true;
  if (!key.startsWith(principal.prefix)) return false;
  // Reject ambiguous paths before they reach the S3 signer or public URL builder.
  if (/[\\%?#\x00-\x20]/.test(key)) return false;
  return key.split("/").every((segment) => segment !== "." && segment !== ".." && segment !== "");
}
