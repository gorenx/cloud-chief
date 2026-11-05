export class Problem extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryable = false,
    public retryAfter?: string,
  ) {
    super(message);
  }
}
export function insist(
  condition: unknown,
  status: number,
  code: string,
  message: string,
): asserts condition {
  if (!condition) throw new Problem(status, code, message);
}
export async function sha256(bytes: Uint8Array | string): Promise<string> {
  const input =
    typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(input).buffer),
    ),
  )
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
