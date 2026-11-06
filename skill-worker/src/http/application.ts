import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z, ZodError } from "zod";
import type { Env } from "../adapters/environment";
import { D1SkillRecords } from "../adapters/records";
import { R2Artifacts } from "../adapters/artifacts";
import {
  authRequest,
  publishers,
  sessionCookie,
  userFromSession,
  verifyUser,
  recoveryPageURL,
} from "../adapters/identity";
import { policy, publisherHeader } from "../contracts/skills";
import { listCatalog, listSkills, publicPackage } from "../catalog/catalog";
import { availableRelease, streamArtifact } from "../downloads/downloads";
import { SkillPublishing } from "../publishing/publishing";
import { insist, Problem } from "./problems";

type Bindings = {
  Bindings: Env;
  Variables: { publisher: string; requestId: string };
};
function bearer(request: Request) {
  return (
    /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ??
    null
  );
}
function originAllowed(request: Request, env: Env) {
  const origin = request.headers.get("origin");
  return (
    origin !== null &&
    [new URL(request.url).origin, env.WEB_ORIGIN].includes(origin)
  );
}
async function jsonBody(request: Request) {
  const length = Number(request.headers.get("content-length") ?? 0);
  insist(
    !length || length <= policy.jsonBytes,
    413,
    "request_too_large",
    "The JSON request is too large.",
  );
  const reader = request.body?.getReader();
  insist(reader, 400, "invalid_json", "A JSON body is required.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.length;
    if (total > policy.jsonBytes) {
      await reader.cancel();
      throw new Problem(
        413,
        "request_too_large",
        "The JSON request is too large.",
      );
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Problem(400, "invalid_json", "Send a valid JSON request.");
  }
}
export function createApp() {
  const app = new Hono<Bindings>();
  app.use("*", async (c, next) => {
    c.set("requestId", crypto.randomUUID());
    await next();
    c.header("x-request-id", c.get("requestId"));
    c.header("x-content-type-options", "nosniff");
    c.header("x-frame-options", "DENY");
    c.header("referrer-policy", "no-referrer");
    c.header(
      "content-security-policy",
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
    );
    if (
      (c.req.path.startsWith("/admin") || c.req.path.startsWith("/v1")) &&
      !c.res.headers.has("cache-control")
    )
      c.header("cache-control", "no-store");
  });
  app.get("/health", (c) => c.json({ ok: true, service: "skill-worker" }));
  app.get("/admin/auth/recovery", (c) => c.redirect(recoveryPageURL(c.env)));
  app.post("/admin/auth/sign-in", async (c) => {
    insist(
      originAllowed(c.req.raw, c.env),
      403,
      "origin_forbidden",
      "Open the management app on its configured origin.",
    );
    const input = z
      .object({ email: z.email(), password: z.string().min(1).max(1024) })
      .strict()
      .parse(await jsonBody(c.req.raw));
    const response = await authRequest(
      c.env,
      "signIn",
      null,
      input,
      c.req.header("cf-connecting-ip"),
    );
    const result = (await response.json()) as { token?: string };
    insist(
      result.token,
      503,
      "auth_unavailable",
      "The existing Auth service did not return a session.",
    );
    const user = await userFromSession(c.env, result.token);
    if (!publishers(c.env).has(user.subject)) {
      // Revoke this newly created session when the account has no publisher role.
      await authRequest(c.env, "signOut", result.token, {});
      throw new Problem(
        403,
        "publisher_required",
        "This account is not in the configured publisher list.",
      );
    }
    setCookie(c, sessionCookie(c.req.raw), result.token, {
      httpOnly: true,
      secure: new URL(c.req.url).protocol === "https:",
      sameSite: "Strict",
      path: "/",
      maxAge: policy.sessionSeconds,
    });
    return c.json(user);
  });
  app.post("/admin/auth/sign-out", async (c) => {
    insist(
      originAllowed(c.req.raw, c.env),
      403,
      "origin_forbidden",
      "Open the management app on its configured origin.",
    );
    const session = getCookie(c, sessionCookie(c.req.raw));
    deleteCookie(c, sessionCookie(c.req.raw), {
      path: "/",
      secure: new URL(c.req.url).protocol === "https:",
    });
    if (session) await authRequest(c.env, "signOut", session, {});
    return c.json({ signedOut: true });
  });
  app.use("/admin/v1/*", async (c, next) => {
    const token = bearer(c.req.raw);
    const session = getCookie(c, sessionCookie(c.req.raw));
    if (!["GET", "HEAD"].includes(c.req.method) && !token)
      insist(
        originAllowed(c.req.raw, c.env),
        403,
        "origin_forbidden",
        "This request has an untrusted origin.",
      );
    const user = token
      ? await verifyUser(c.env, token)
      : session
        ? await userFromSession(c.env, session)
        : await verifyUser(c.env, null);
    insist(
      publishers(c.env).has(user.subject),
      403,
      "publisher_required",
      "This account does not have publisher access.",
    );
    if (
      !["GET", "HEAD"].includes(c.req.method) &&
      (!token || c.req.header(publisherHeader))
    )
      insist(
        c.req.header(publisherHeader) === user.subject,
        409,
        "publisher_changed",
        "The signed-in publisher changed. Refresh and review the original operation.",
      );
    c.set("publisher", user.subject);
    await next();
  });
  app.get("/admin/v1/session", (c) => c.json({ subject: c.get("publisher") }));
  app.get("/admin/v1/catalog", async (c) => {
    const s = await new D1SkillRecords(c.env.DB).read();
    return c.json({
      ...s,
      releases: s.releases.map(({ artifactKey, ...release }) => release),
    });
  });
  const publishing = (env: Env) =>
    new SkillPublishing(
      new D1SkillRecords(env.DB),
      new R2Artifacts(env.BUCKET),
    );
  app.post("/admin/v1/skills/operations", async (c) =>
    c.json(
      await publishing(c.env).prepare(
        await jsonBody(c.req.raw),
        c.get("publisher"),
      ),
      202,
    ),
  );
  app.get("/admin/v1/skills/operations/:id", async (c) => {
    const operation = await new D1SkillRecords(c.env.DB).findOperation(
      c.req.param("id"),
    );
    insist(
      operation,
      404,
      "operation_not_found",
      "The original operation was not found.",
    );
    return c.json(operation);
  });
  app.put("/admin/v1/skills/operations/:id/artifact", async (c) => {
    insist(
      c.req.raw.body,
      400,
      "artifact_required",
      "Choose the prepared ZIP package.",
    );
    const length = Number(c.req.header("content-length"));
    insist(
      Number.isSafeInteger(length) &&
        length > 0 &&
        length <= policy.artifactBytes,
      411,
      "artifact_length",
      "Supply the fixed package content length.",
    );
    return c.json(
      await publishing(c.env).upload(
        c.req.param("id"),
        c.get("publisher"),
        c.req.raw.body,
        length,
      ),
    );
  });
  app.post("/admin/v1/skills/operations/:id/commit", async (c) =>
    c.json(
      await publishing(c.env).commit(c.req.param("id"), c.get("publisher")),
    ),
  );
  app.post("/admin/v1/skills/operations/:id/cancel", async (c) =>
    c.json(
      await publishing(c.env).cancel(c.req.param("id"), c.get("publisher")),
    ),
  );
  app.get("/v1/skills/catalog", async c=>c.json(await listSkills(await new D1SkillRecords(c.env.DB).readCatalog(),new URL(c.req.url).searchParams)));
  app.get("/v1/skills/packages", async (c) =>
    c.json(
      await listCatalog(
        await new D1SkillRecords(c.env.DB).readCatalog(),
        new URL(c.req.url).searchParams,
      ),
    ),
  );
  app.get("/v1/skills/packages/:packageId", async (c) =>
    c.json(
      publicPackage(
        await new D1SkillRecords(c.env.DB).readCatalog(),
        c.req.param("packageId"),
      ),
    ),
  );
  app.get("/v1/skills/packages/:packageId/releases/:releaseId", async (c) => {
    const release = availableRelease(
      await new D1SkillRecords(c.env.DB).readCatalog(),
      c.req.param("packageId"),
      c.req.param("releaseId"),
    );
    return c.json({
      manifest: release.manifest,
      manifestDigest: release.manifestDigest,
      downloadEndpoint: `/v1/skills/packages/${release.packageId}/releases/${release.id}/artifact`,
    });
  });
  app.on(
    ["GET", "HEAD"],
    "/v1/skills/packages/:packageId/releases/:releaseId/artifact",
    async (c) => {
      await verifyUser(c.env, bearer(c.req.raw));
      const release = availableRelease(
        await new D1SkillRecords(c.env.DB).readCatalog(),
        c.req.param("packageId"),
        c.req.param("releaseId"),
      );
      return streamArtifact(c.req.raw, release, c.env.BUCKET);
    },
  );
  app.get("*", async (c) => {
    if (c.req.path.startsWith("/admin/") || c.req.path.startsWith("/v1/"))
      throw new Problem(404, "not_found", "This API endpoint was not found.");
    return c.env.ASSETS.fetch(c.req.raw);
  });
  app.notFound((c) =>
    c.json(
      {
        code: "not_found",
        message: "This endpoint was not found.",
        requestId: c.get("requestId"),
        retryable: false,
      },
      404,
    ),
  );
  app.onError((error, c) => {
    const problem =
      error instanceof Problem
        ? error
        : error instanceof ZodError
          ? new Problem(
              400,
              "invalid_request",
              error.issues[0]?.message ?? "The request is invalid.",
            )
          : new Problem(
              503,
              "service_unavailable",
              "The service could not complete this request. Reconcile any original operation before retrying.",
              true,
            );
    if (problem.retryAfter) c.header("retry-after", problem.retryAfter);
    return c.json(
      {
        code: problem.code,
        message: problem.message,
        requestId: c.get("requestId"),
        retryable: problem.retryable,
      },
      problem.status as 400,
    );
  });
  return app;
}
