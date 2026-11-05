export function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "cache-control": "no-store",
    },
  });
}

export function problem(status: number, error: string, detail?: string): Response {
  return json({ error, detail }, status);
}
