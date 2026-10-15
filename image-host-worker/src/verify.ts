// 上传后校验（commit）：预签名 PUT 无法强制 Content-Length 与真实类型，
// 这里通过 R2 binding 做事后核查——head 查实际大小，range 读前 16 字节做魔数嗅探。
// 字节仍不经过 Worker：只读 16 字节的头部。

import { maxUploadBytes } from "./config";
import { contentTypeForKey } from "./keys";
import type { Env } from "./types";

// 嗅探前 16 字节能识别的图片类型；无法识别返回 null。
export function sniffImageType(bytes: Uint8Array): string | null {
  const has = (offset: number, ...pattern: number[]) =>
    pattern.every((b, i) => bytes[offset + i] === b);
  const ascii = (offset: number, len: number) =>
    String.fromCharCode(...bytes.slice(offset, offset + len));

  if (has(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (has(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
  if (ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    if (brand === "avif" || brand === "avis") return "image/avif";
    return null; // 其他 ISO-BMFF（heic/mp4 等）不在嗅探白名单
  }
  if (ascii(0, 2) === "BM") return "image/bmp";
  if (has(0, 0x00, 0x00, 0x01, 0x00)) return "image/x-icon";

  // svg 是文本格式：嗅探 BOM/空白后的 <?xml 或 <svg
  const head = new TextDecoder().decode(bytes.slice(0, 16)).trimStart().toLowerCase();
  if (head.startsWith("<?xml") || head.startsWith("<svg")) return "image/svg+xml";
  return null;
}

export interface CommitResult {
  status: number;
  body: Record<string, unknown>;
}

export async function commitObject(
  env: Env,
  key: string,
  deleteOnViolation: boolean,
): Promise<CommitResult> {
  const head = await env.BUCKET.head(key);
  if (!head) return { status: 404, body: { error: "object not found" } };

  const violations: string[] = [];
  const max = maxUploadBytes(env);
  if (head.size > max) {
    violations.push(`size ${head.size} exceeds limit ${max}`);
  }

  const declared = contentTypeForKey(key);
  if (declared) {
    const obj = await env.BUCKET.get(key, { range: { offset: 0, length: 16 } });
    if (obj) {
      const sniffed = sniffImageType(new Uint8Array(await obj.arrayBuffer()));
      if (sniffed !== declared) {
        violations.push(
          `content is ${sniffed ?? "not a recognized image"} but key declares ${declared}`,
        );
      }
    }
  }

  if (violations.length) {
    let deleted = false;
    if (deleteOnViolation) {
      await env.BUCKET.delete(key);
      deleted = true;
    }
    return { status: 422, body: { key, ok: false, violations, deleted } };
  }

  return {
    status: 200,
    body: {
      key,
      ok: true,
      violations: [],
      size: head.size,
      uploaded: head.uploaded.toISOString(),
      contentType: head.httpMetadata?.contentType ?? declared ?? null,
    },
  };
}
