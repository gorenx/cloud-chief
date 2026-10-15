// S3 SigV4 预签名 URL 生成（R2 兼容，region 固定 "auto"）。
//
// 规范依据 AWS "Authenticating Requests: Using Query Parameters (SigV4)"：
// - 只签 host 头：客户端无需复现其他请求头，curl/fetch/PicGo 类工具兼容性最好；
// - payload 固定 UNSIGNED-PAYLOAD（查询参数不携带内容哈希）；
// - 查询参数为 X-Amz-Algorithm/Credential/Date/Expires/SignedHeaders（按名排序），
//   最后追加 X-Amz-Signature。
// 正确性由 test/presign.test.ts 的黄金向量保证（botocore 固定时间戳生成）。

import { encoder, hmacSha256, sha256Hex, toHex } from "./crypto";

export interface PresignOptions {
  method: "GET" | "PUT" | "HEAD" | "DELETE";
  /** 端点主机名，例如 "<account_id>.r2.cloudflarestorage.com"。 */
  host: string;
  /** 规范路径（原始未编码）。R2 path-style 为 "/<bucket>/<key>"。 */
  path: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** R2 固定为 "auto"。 */
  region: string;
  expiresInSeconds: number;
  /** 测试注入用；默认当前时间。 */
  now?: Date;
}

export interface Presigned {
  url: string;
  expiresAt: Date;
}

// RFC3986 百分号编码：canonical URI 保留 "/" 分隔符，查询参数与值全编码。
function uriEncode(value: string, keepSlash: boolean): string {
  let out = "";
  for (const ch of value) {
    if (/[A-Za-z0-9-._~]/.test(ch) || (keepSlash && ch === "/")) {
      out += ch;
    } else {
      for (const b of encoder.encode(ch)) {
        out += `%${b.toString(16).toUpperCase()}`;
      }
    }
  }
  return out;
}

function toAmzDate(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export async function presign(opts: PresignOptions): Promise<Presigned> {
  const now = opts.now ?? new Date();
  const amzDate = toAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${opts.region}/s3/aws4_request`;

  const canonicalUri = uriEncode(opts.path, true);
  const params: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${opts.accessKeyId}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(opts.expiresInSeconds)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  params.sort(([a], [b]) => (a < b ? -1 : 1));
  const canonicalQuery = params
    .map(([k, v]) => `${uriEncode(k, false)}=${uriEncode(v, false)}`)
    .join("&");

  const canonicalRequest =
    `${opts.method.toUpperCase()}\n${canonicalUri}\n${canonicalQuery}\n` +
    `host:${opts.host}\n\nhost\nUNSIGNED-PAYLOAD`;

  const stringToSign =
    `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${await sha256Hex(canonicalRequest)}`;

  // 签名密钥派生链：kSecret → kDate → kRegion → kService → kSigning。
  const kDate = await hmacSha256(encoder.encode(`AWS4${opts.secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, opts.region);
  const kService = await hmacSha256(kRegion, "s3");
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return {
    url: `https://${opts.host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    expiresAt: new Date(now.getTime() + opts.expiresInSeconds * 1000),
  };
}
