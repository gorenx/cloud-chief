import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { authInputPolicy } from "../contracts/http";

const changePath = "/change-password";
export const resetEndpoint = "/reset-password";
export function requestPolicy() {
  return {
    id: "auth-request-policy" as const,
    hooks: {
      before: [
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (context) => {
            for (const field of authInputPolicy.collectionFields) {
              const value = context.body?.[field];
              if (
                Array.isArray(value) &&
                value.length > authInputPolicy.collectionEntries
              )
                throw new APIError("BAD_REQUEST", {
                  code: "TOO_MANY_ENTRIES",
                  message: "The request contains too many collection entries.",
                });
            }
            // The credential batch revokes every session. Native replacement-session
            // creation would otherwise sign the changing caller straight back in.
            if (context.path === changePath)
              return {
                context: {
                  body: { ...context.body, revokeOtherSessions: false },
                },
              };
          }),
        },
      ],
      after: [
        {
          matcher: (context) =>
            context.path === changePath || context.path === resetEndpoint,
          handler: createAuthMiddleware(async (context) => {
            const raw = context.context.returned;
            const result =
              raw instanceof Response
                ? raw.ok
                  ? await raw.clone().json()
                  : null
                : raw;
            if (
              result &&
              typeof result === "object" &&
              (("status" in result && result.status === true) ||
                ("user" in result && result.user))
            )
              deleteSessionCookie(context);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
