import { baseURL } from "./config";
import { recoveryPolicy } from "../contracts/passwords";
import { passwordEnglish } from "../locales/en";
import { passwordChinese } from "../locales/zh";
import type { Env } from "./types";

const resendEndpoint = "https://api.resend.com/emails";
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
export function recoveryEnabled(env: Env): boolean {
  return Boolean(env.RESEND_API_KEY?.trim() && env.MAIL_FROM?.trim());
}
export async function sendRecoveryMail(
  env: Env,
  request: Request,
  recipient: string,
  resetURL: string,
  token: string,
): Promise<void> {
  const endpoint = new URL(env.RESEND_API_URL || resendEndpoint);
  if (
    endpoint.href !== resendEndpoint &&
    !(
      endpoint.protocol === "http:" &&
      loopbackHosts.has(endpoint.hostname) &&
      loopbackHosts.has(new URL(baseURL(env, request)).hostname)
    )
  )
    throw new Error("The recovery email endpoint is not permitted.");
  const copy = (request.headers.get("accept-language") ?? "en").startsWith("zh")
    ? passwordChinese
    : passwordEnglish;
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
    ),
  )
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
      "idempotency-key": `password-reset/${digest}`,
    },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [recipient],
      subject: copy.mailSubject,
      text: `${copy.mailText}\n\n${resetURL}`,
    }),
    signal: AbortSignal.timeout(recoveryPolicy.deliveryMilliseconds),
  });
  if (!response.ok)
    throw new Error("The recovery email provider rejected delivery.");
}
