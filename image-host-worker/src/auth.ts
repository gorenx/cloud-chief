// Bearer 令牌校验。AUTH_TOKENS 为逗号分隔的静态令牌（secret）。
// Workers 没有原生 timingSafeEqual，先哈希再比对，避免对原始令牌的时序侧信道。

import { sha256Hex } from "./crypto";
import type { Env } from "./types";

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
  const valid = parseTokens(env);
  if (!valid.length) return false;

  const supplied = await sha256Hex(token);
  for (const t of valid) {
    if ((await sha256Hex(t)) === supplied) return true;
  }
  return false;
}
