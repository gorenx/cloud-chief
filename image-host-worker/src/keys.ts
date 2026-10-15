// 对象 key 生成、content-type 与扩展名的双向映射。

export const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/x-icon": "ico",
};

// 小写化并去掉 ";charset=..." 等参数。
export function normalizeContentType(raw: string | undefined): string | null {
  const t = (raw ?? "").trim().toLowerCase().split(";")[0].trim();
  return t || null;
}

export function extForContentType(contentType: string): string | null {
  return EXT_BY_TYPE[contentType] ?? null;
}

// 从 key 扩展名反查声明的 content-type（commit 校验用）。
export function contentTypeForKey(key: string): string | null {
  const ext = key.includes(".") ? key.split(".").pop()!.toLowerCase() : "";
  if (!ext) return null;
  for (const [t, e] of Object.entries(EXT_BY_TYPE)) {
    if (e === ext) return t;
  }
  return null;
}

function randomHex(chars: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(chars / 2)));
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out.slice(0, chars);
}

// key 布局：i/<yyyy>/<MM>/<dd>/<16位随机hex>.<ext>
// 日期分层便于按天浏览；随机段避免枚举与覆盖。
export function generateObjectKey(ext: string, now = new Date()): string {
  const y = String(now.getUTCFullYear()).padStart(4, "0");
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `i/${y}/${m}/${d}/${randomHex(16)}.${ext}`;
}
