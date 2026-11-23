import { createPrivateKey, sign } from "node:crypto";
import type { ProductFeedbackDraft } from "./feedback-http";

const githubAPI = "https://api.github.com";
const githubAPIVersion = "2026-03-10";
const githubRequestTimeoutMs = 5_000;
const reconciliationPages = 2;
const issuesPerPage = 100;
const reconciliationClockSkewMs = 60_000;
const rejectedIssueStatuses = new Set([400, 401, 403, 404, 410, 422, 429]);
const repositoryPattern = /^[a-z\d][a-z\d-]{0,38}\/[-a-z\d._]{1,100}$/i;

export type GitHubFeedback = ProductFeedbackDraft & { version?: string };

export interface GitHubIssues {
  prepare(): Promise<string>;
  create(
    token: string,
    feedback: GitHubFeedback,
    marker: string,
  ): Promise<number | null>;
  find(
    token: string,
    marker: string,
    attemptedAt: number,
    startPage: number,
  ): Promise<{ issue: number } | { nextPage: number }>;
}

function encodeJWTPart(part: object) {
  return Buffer.from(JSON.stringify(part)).toString("base64url");
}

export function githubIssues({
  repository,
  appId,
  installationId,
  privateKey,
  request = fetch,
}: {
  repository: string;
  appId: string;
  installationId: string;
  privateKey: string;
  request?: typeof fetch;
}): GitHubIssues {
  if (typeof repository !== "string" || !repositoryPattern.test(repository))
    throw Error("Invalid feedback GitHub repository.");
  const repositoryName = repository.split("/")[1];
  if (repositoryName === "." || repositoryName === "..")
    throw Error("Invalid feedback GitHub repository.");
  if (!/^\d+$/.test(appId) || !/^\d+$/.test(installationId))
    throw Error("Invalid GitHub App configuration.");
  const issueRoute = `/repos/${repository}/issues`;
  const issueURL = `https://github.com/${repository.toLowerCase()}/issues/`;

  function github(path: string, token: string, options: RequestInit = {}) {
    return request(new URL(path, githubAPI), {
      ...options,
      redirect: "manual",
      signal: AbortSignal.timeout(githubRequestTimeoutMs),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "Impact-Feedback",
        "X-GitHub-Api-Version": githubAPIVersion,
      },
    });
  }

  function issueNumber(
    value: unknown,
    marker: string,
    requireAppAttribution: boolean,
  ): number | null {
    const issue = value as {
      number?: unknown;
      body?: unknown;
      html_url?: unknown;
      pull_request?: unknown;
      performed_via_github_app?: { id?: unknown } | null;
    } | null;
    if (
      typeof issue?.number !== "number" ||
      !Number.isSafeInteger(issue.number) ||
      issue.number <= 0 ||
      issue.pull_request ||
      (requireAppAttribution &&
        issue.performed_via_github_app?.id !== Number(appId)) ||
      typeof issue.html_url !== "string" ||
      issue.html_url.toLowerCase() !== `${issueURL}${issue.number}` ||
      typeof issue.body !== "string" ||
      !issue.body.trimEnd().endsWith(`\n${marker}`)
    )
      return null;
    return issue.number;
  }

  return {
    async prepare() {
      const now = Math.floor(Date.now() / 1000);
      const claims = [
        encodeJWTPart({ alg: "RS256", typ: "JWT" }),
        encodeJWTPart({ iss: appId, iat: now - 60, exp: now + 540 }),
      ].join(".");
      const signature = sign(
        "RSA-SHA256",
        Buffer.from(claims),
        createPrivateKey(privateKey),
      );
      const response = await github(
        `/app/installations/${installationId}/access_tokens`,
        `${claims}.${signature.toString("base64url")}`,
        {
          method: "POST",
          body: JSON.stringify({
            repositories: [repositoryName],
            permissions: { issues: "write" },
          }),
        },
      );
      if (!response.ok) throw Error("GitHub App authorization failed.");
      const { token } = (await response.json()) as { token?: unknown };
      if (typeof token !== "string" || !token)
        throw Error("Invalid GitHub token response.");
      return token;
    },
    async create(token, feedback, marker) {
      const titlePrefix =
        feedback.category === "bug" ? "[Bug]" : "[Suggestion]";
      const description = feedback.description
        .split(/\r\n?|\n/)
        .map((line) => `    ${line}`)
        .join("\n");
      const version = feedback.version
        ? `Impact version: ${feedback.version}\n\n`
        : "";
      const response = await github(issueRoute, token, {
        method: "POST",
        body: JSON.stringify({
          title: `${titlePrefix} ${feedback.title}`,
          body: `${version}${description}\n\n${marker}`,
        }),
      });
      if (rejectedIssueStatuses.has(response.status)) return null;
      if (response.status !== 201)
        throw Error("GitHub creation result is unknown.");
      const number = issueNumber(await response.json(), marker, false);
      if (!number)
        throw Error("GitHub creation receipt could not be verified.");
      return number;
    },
    async find(token, marker, attemptedAt, startPage) {
      for (let offset = 0; offset < reconciliationPages; offset++) {
        const page = startPage + offset;
        const query = new URLSearchParams({
          state: "all",
          sort: "created",
          direction: "asc",
          since: new Date(
            attemptedAt - reconciliationClockSkewMs,
          ).toISOString(),
          per_page: String(issuesPerPage),
          page: String(page),
        });
        const response = await github(`${issueRoute}?${query}`, token);
        if (!response.ok) throw Error("GitHub issue lookup failed.");
        const issues: unknown = await response.json();
        if (!Array.isArray(issues))
          throw Error("Invalid GitHub issues response.");
        for (const issue of issues) {
          const number = issueNumber(issue, marker, true);
          if (number) return { issue: number };
        }
        if (!/;\s*rel="next"/.test(response.headers.get("Link") ?? ""))
          return { nextPage: 1 };
      }
      return { nextPage: startPage + reconciliationPages };
    },
  };
}
