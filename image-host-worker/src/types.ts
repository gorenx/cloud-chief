export interface Env {
  // 预签名走 R2 的 S3 API 端点（region 固定 auto），需要 S3 兼容凭证（secret）。
  R2_ACCOUNT_ID: string;
  R2_BUCKET: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;

  // 公共直链模式：绑定到桶的自定义域（或 r2.dev）；留空 = 私有模式（短期预签名 GET）。
  PUBLIC_BASE_URL: string;
  // 预签名有效期（秒），默认 300，R2 上限 604800。
  PRESIGN_TTL_SECONDS: string;
  // 上传大小上限（字节），默认 25 MiB。
  MAX_UPLOAD_BYTES: string;
  // 允许的图片 content-type 白名单（逗号分隔）。
  ALLOWED_CONTENT_TYPES: string;
  // Privileged Worker tokens, comma-separated (secret).
  AUTH_TOKENS: string;

  // Optional short-lived user JWT verification. Configure all three to enable it.
  AUTH_JWT_ISSUER?: string;
  AUTH_JWT_AUDIENCE?: string;
  AUTH_JWKS_URL?: string;

  // 管理面操作（list/head/delete/commit）走 binding；预签名不需要它。
  BUCKET: R2Bucket;
}
