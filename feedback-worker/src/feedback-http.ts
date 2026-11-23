export const productFeedbackPath = "/v1/feedback";
export const productFeedbackLimits = {
  title: 120,
  description: 4_000,
  requestBytes: 32_768,
} as const;

export type ProductFeedbackDraft = {
  category: "bug" | "suggestion";
  title: string;
  description: string;
};

export type ProductFeedbackReceipt = {
  state: "accepted" | "rejected" | "pending" | "missing" | "limited";
};

export function isFeedbackSubmissionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(
      value,
    )
  );
}

export function isFeedbackReceiptKey(value: unknown): value is string {
  return typeof value === "string" && /^[\da-f]{64}$/.test(value);
}

export function isProductFeedbackVersion(value: unknown): value is string {
  return typeof value === "string" && /^[\w.+-]{1,64}$/.test(value);
}

export function parseProductFeedbackDraft(
  value: unknown,
): ProductFeedbackDraft {
  const draft = value as Partial<ProductFeedbackDraft> | null;
  if (
    (draft?.category !== "bug" && draft?.category !== "suggestion") ||
    typeof draft.title !== "string" ||
    typeof draft.description !== "string" ||
    draft.title.length > productFeedbackLimits.title ||
    draft.description.length > productFeedbackLimits.description ||
    !draft.title.trim() ||
    !draft.description.trim() ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(draft.title) ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(draft.description)
  )
    throw Error("Enter a title and a description for your feedback.");
  return {
    category: draft.category,
    title: draft.title.trim(),
    description: draft.description.trim(),
  };
}

export async function readProductFeedbackJSON(
  body: ReadableStream<Uint8Array> | null,
  maximumBytes: number,
): Promise<unknown> {
  const reader = body?.getReader();
  if (!reader) throw Error("Feedback response body is missing.");
  const bytes = new Uint8Array(maximumBytes);
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (part.value.byteLength > bytes.length - size)
        throw Error("Feedback body is too large.");
      bytes.set(part.value, size);
      size += part.value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
  );
}
