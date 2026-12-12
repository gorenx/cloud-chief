import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright";
import { creationDesktop } from "../contracts/creation-desktop";

test("browser pages send the PKCE contract and expose the exact desktop callback", async (t) => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "en-US" });
  const origin = "https://issuer.example.test";
  const params = new URLSearchParams({
    state: randomBytes(32).toString("base64url"),
    code_challenge: randomBytes(32).toString("base64url"),
  });
  const handoff = Buffer.from(
    JSON.stringify({
      identifier: randomBytes(16).toString("hex"),
      state: params.get("state"),
    }),
  ).toString("base64url");
  const complete =
    origin + creationDesktop.completePath + "?state=" + params.get("state");
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/auth/sign-in/social") {
      assert.equal(url.searchParams.get("client_id"), creationDesktop.clientID);
      assert.equal(url.searchParams.get("state"), params.get("state"));
      assert.equal(
        url.searchParams.get("code_challenge"),
        params.get("code_challenge"),
      );
      assert.equal(url.searchParams.get("code_challenge_method"), "S256");
      const body = route.request().postDataJSON();
      assert.equal(body.provider, "google");
      assert.equal(origin + body.callbackURL, complete);
      await page.context().addCookies([
        {
          name: "better-auth." + creationDesktop.clientID,
          value: handoff,
          url: origin,
        },
      ]);
      return route.fulfill({ json: { url: complete, redirect: true } });
    }
    if (url.pathname.startsWith("/api/")) return route.abort();
    const asset = url.pathname.startsWith("/assets/")
      ? url.pathname
      : "index.html";
    return route.fulfill({ path: join("web/dist", asset) });
  });
  await page.goto(origin + creationDesktop.startPath + "?" + params);
  await page.getByRole("button", { name: /Google/ }).click();
  await page.waitForURL(complete);
  const link = page.getByRole("link", {
    name: /Open desktop app|打开桌面应用/,
  });
  await link.waitFor();
  assert.equal(
    await link.getAttribute("href"),
    creationDesktop.protocol + "://auth/callback#token=" + handoff,
  );
  const stale = new URL(complete);
  stale.searchParams.set("state", randomBytes(32).toString("base64url"));
  await page
    .context()
    .addCookies([
      {
        name: "better-auth." + creationDesktop.clientID,
        value: handoff,
        url: origin,
      },
    ]);
  await page.goto(stale.href);
  await page.getByRole("alert").waitFor();
  assert.equal(
    await page.getByRole("link", { name: /Open desktop app/ }).count(),
    0,
  );
  await page.goto(origin + creationDesktop.errorPath);
  await page.getByRole("alert").waitFor();
});

test("an unlinked desktop user can open the account page and link Google", async (t) => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "en-US" });
  const origin = "https://issuer.example.test";
  const userId = randomBytes(16).toString("hex");
  let failRead = true;
  let signedIn = false;
  let linked = false;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/auth/get-session")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          signedIn
            ? {
                user: {
                  id: userId,
                  name: "Owner",
                  email: "owner@example.test",
                },
                session: { userId },
              }
            : null,
        ),
      });
    if (url.pathname === "/api/auth/list-accounts" && failRead) {
      failRead = false;
      return route.fulfill({
        status: 503,
        json: { message: "Temporarily unavailable" },
      });
    }
    if (url.pathname === "/api/auth/list-accounts")
      return route.fulfill({
        json: linked ? [{ userId, providerId: "google" }] : [],
      });
    if (url.pathname === "/api/auth/link-social") {
      const body = route.request().postDataJSON();
      assert.equal(body.provider, "google");
      assert.equal(body.callbackURL, "/");
      linked = true;
      return route.fulfill({ json: { url: origin + "/", redirect: true } });
    }
    if (url.pathname.startsWith("/api/")) return route.abort();
    return route.fulfill({
      path: join(
        "web/dist",
        url.pathname.startsWith("/assets/") ? url.pathname : "index.html",
      ),
    });
  });
  await page.goto(
    origin + creationDesktop.errorPath + "?error=account_not_linked",
  );
  await page.getByRole("link", { name: "Open Impact account" }).click();
  await page.waitForURL(origin + "/sign-in");
  signedIn = true;
  await page.goto(origin);
  await page
    .getByRole("button", { name: "Retry loading linked accounts" })
    .click();
  await page.getByRole("button", { name: "Link Google" }).click();
  await page.getByText("Google is linked.", { exact: false }).waitFor();
});
