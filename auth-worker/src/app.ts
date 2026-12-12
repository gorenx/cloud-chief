import { creationDesktop } from "../contracts/creation-desktop";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { authInputPolicy } from "../contracts/http";
import {
  createAuth,
  requireJwt,
  requireSession,
  sessionFromRequest,
} from "./auth";
import { appName, corsOrigin, isEnabled } from "./config";
import { json, problem } from "./http";
import type { AppBindings } from "./types";
import { passwordPath, recoveryPaths } from "../contracts/passwords";

export function createApp() {
  const app = new Hono<AppBindings>();

  app.use("*", async (c, next) => {
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("x-frame-options", "DENY");
    c.header("referrer-policy", "no-referrer");
    c.header(
      "content-security-policy",
      "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
    );
    if (c.req.path.startsWith("/api/")) c.header("cache-control", "no-store");
  });
  app.use(
    "*",
    cors({
      origin: (origin, c) => corsOrigin(c.env, c.req.raw, origin) ?? "",
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["authorization", "content-type"],
      exposeHeaders: ["set-auth-token", "set-auth-jwt"],
      credentials: true,
      maxAge: 600,
    }),
  );

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: authInputPolicy.bodyBytes,
      onError: () =>
        problem(413, "request_too_large", "The request body is too large."),
    }),
  );

  app.get("/api/info", (c) =>
    json({
      ok: true,
      service: appName(c.env),
      authBasePath: "/api/auth",
      endpoints: {
        signInPage: "/sign-in",
        signUpPage: "/sign-up",
        changePasswordPage: passwordPath,
        recoveryPage: recoveryPaths.request,
        creationDesktopSignIn: creationDesktop.startPath,
        creationDesktopToken: creationDesktop.tokenPath,
        betterAuth: "/api/auth/*",
        session: "/api/session",
        jwtProtected: "/api/protected/jwt",
        sessionProtected: "/api/protected/session",
        jwks: "/api/auth/jwks",
        oauthDiscovery: "/api/auth/.well-known/openid-configuration",
      },
    }),
  );

  app.get("/health", (c) => c.text("ok"));
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    return (await createAuth(c.env, c.req.raw, c.executionCtx)).handler(
      c.req.raw,
    );
  });

  app.on(["GET", "POST"], "/.well-known/*", async (c) => {
    const url = new URL(c.req.url);
    if (url.pathname === "/.well-known/openid-configuration") {
      url.pathname = "/api/auth/.well-known/openid-configuration";
    }
    return (await createAuth(c.env, c.req.raw)).handler(
      new Request(url, c.req.raw),
    );
  });

  app.post(creationDesktop.tokenPath, async (c) => {
    if (isEnabled(c.env.OAUTH_STRICT)) return problem(404, "not_found");
    const authorization = c.req.header("authorization");
    if (!authorization?.startsWith("Bearer "))
      return problem(401, "unauthorized");
    const auth = await createAuth(c.env, c.req.raw, c.executionCtx);
    const session = await auth.api.getSession({
      headers: new Headers({ authorization }),
      query: { disableCookieCache: true },
    });
    if (!session || session.session.userId !== session.user.id)
      return problem(401, "unauthorized");
    const iat = Math.floor(Date.now() / 1000);
    const exp = Math.min(
      iat + creationDesktop.proofLifetimeSeconds,
      Math.floor(session.session.expiresAt.getTime() / 1000),
    );
    if (exp <= iat) return problem(401, "unauthorized");
    return json(
      await auth.api.signJWT({
        body: {
          payload: {
            sub: session.user.id,
            aud: creationDesktop.audience,
            iat,
            exp,
          },
        },
      }),
    );
  });

  app.get("/api/session", async (c) => {
    const session = await sessionFromRequest(c);
    return json({ authenticated: Boolean(session), session });
  });

  app.get("/api/protected/session", requireSession, (c) => {
    return json({
      ok: true,
      auth: "better-auth-session",
      user: c.get("session")?.user,
    });
  });

  app.get("/api/protected/jwt", requireJwt, (c) => {
    return json({
      ok: true,
      auth: "jwt",
      payload: c.get("jwtPayload"),
    });
  });

  app.get("*", async (c) => {
    const pathname = new URL(c.req.url).pathname;
    if (
      pathname === "/api" ||
      pathname.startsWith("/api/") ||
      pathname.startsWith("/.well-known/")
    )
      return problem(404, "not_found");
    const response = await c.env.ASSETS.fetch(c.req.raw);
    const headers = new Headers(response.headers);
    headers.set("referrer-policy", "no-referrer");
    if (headers.get("content-type")?.includes("text/html"))
      headers.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  });
  app.notFound(() => problem(404, "not_found"));

  app.onError(() => {
    console.error("The authentication request could not be completed.");
    return problem(500, "internal_error");
  });

  return app;
}
