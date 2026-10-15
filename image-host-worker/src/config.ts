// 运行时配置解析：全部带默认值，非法值回退默认。

import type { Env } from "./types";

export const DEFAULT_TTL_SECONDS = 300;
export const MAX_TTL_SECONDS = 604800; // R2 上限 7 天
export const DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB
export const DEFAULT_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
];

export function ttlSeconds(env: Env): number {
  const n = Number.parseInt(env.PRESIGN_TTL_SECONDS ?? "", 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TTL_SECONDS;
  return Math.min(n, MAX_TTL_SECONDS);
}

export function maxUploadBytes(env: Env): number {
  const n = Number.parseInt(env.MAX_UPLOAD_BYTES ?? "", 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_UPLOAD_BYTES;
  return n;
}

export function allowedContentTypes(env: Env): string[] {
  const raw = (env.ALLOWED_CONTENT_TYPES ?? "").trim();
  if (!raw) return [...DEFAULT_CONTENT_TYPES];
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// 去掉尾部斜杠后的公共直链基址；空 = 私有模式。
export function publicBaseUrl(env: Env): string | null {
  const base = (env.PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "");
  return base || null;
}

export function r2S3Host(env: Env): string {
  return `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
}

// 预签名必需的配置：缺项直接报错，避免签出指向错误端点的 URL。
export function requirePresignConfig(env: Env): string | null {
  const missing = (["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const)
    .filter((k) => !(env[k] ?? "").trim());
  return missing.length ? `worker misconfigured, missing: ${missing.join(", ")}` : null;
}
