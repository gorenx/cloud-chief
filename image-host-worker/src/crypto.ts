// Web Crypto 辅助：SigV4 签名与令牌比较共用。

export const encoder = new TextEncoder();

export function toHex(data: ArrayBuffer | Uint8Array): string {
  let out = "";
  for (const b of data instanceof Uint8Array ? data : new Uint8Array(data)) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

export async function hmacSha256(key: Uint8Array, text: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(text)));
}
