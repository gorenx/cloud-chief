import type {
  Operation,
  OperationRequest,
  Release,
  Snapshot,
} from "../../src/contracts/skills";
export type Catalog = Omit<Snapshot, "releases"> & {
  releases: Omit<Release, "artifactKey">[];
};
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body instanceof Blob
        ? {}
        : { "content-type": "application/json" }),
      ...options.headers,
    },
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new ApiError(
      "The service returned an unexpected response. Check the original operation status before retrying.",
      response.status,
      "unexpected_response",
    );
  }
  if (!response.ok)
    throw new ApiError(
      result.message ?? "The request could not be completed.",
      response.status,
      result.code ?? "request_failed",
    );
  return result as T;
}
export const operations = {
  prepare: (request: OperationRequest) =>
    api<Operation>("/admin/v1/skills/operations", {
      method: "POST",
      body: JSON.stringify(request),
    }),
  inspect: (id: string) =>
    api<Operation>(`/admin/v1/skills/operations/${encodeURIComponent(id)}`),
  commit: (id: string) =>
    api<Operation>(
      `/admin/v1/skills/operations/${encodeURIComponent(id)}/commit`,
      { method: "POST" },
    ),
  cancel: (id: string) =>
    api<Operation>(
      `/admin/v1/skills/operations/${encodeURIComponent(id)}/cancel`,
      { method: "POST" },
    ),
  upload: (id: string, blob: Blob) =>
    api<Operation>(
      `/admin/v1/skills/operations/${encodeURIComponent(id)}/artifact`,
      { method: "PUT", body: blob },
    ),
};
