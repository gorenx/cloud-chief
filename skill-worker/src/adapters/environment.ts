export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS: Fetcher;
  AUTH_BASE_URL: string;
  AUTH_JWT_ISSUER: string;
  AUTH_JWT_AUDIENCE: string;
  AUTH_JWKS_URL: string;
  PUBLISHER_SUBS: string;
  WEB_ORIGIN?: string;
}
