import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { deliverFeedback, handleFeedback } from "../src/index";
import { githubIssues, type GitHubIssues } from "../src/github-issues";

const service = "https://feedback.invalid/v1/feedback";
const bug = {
  category: "bug",
  title: "Rendering issue",
  description: "First line\nSecond line",
  version: "0.3.5",
};

async function fixture() {
  const database = new DatabaseSync(":memory:");
  type Bindings = Parameters<typeof handleFeedback>[1];
  type Statement = ReturnType<Bindings["FEEDBACK"]["prepare"]>;
  const bindings: Bindings = {
    FEEDBACK: {
      prepare(query: string) {
        const statement = database.prepare(query);
        return {
          bind(...params: (number | string | null)[]) {
            return {
              first: async <Row>() =>
                (statement.get(...params) ?? null) as Row | null,
              run: async () => ({
                meta: { changes: Number(statement.run(...params).changes) },
              }),
            } as Statement;
          },
        } as Statement;
      },
    },
    FEEDBACK_LIMIT: { limit: async () => ({ success: true }) },
    GITHUB_APP_ID: "",
    GITHUB_INSTALLATION_ID: "",
    GITHUB_PRIVATE_KEY: "",
    GITHUB_REPOSITORY: "fixture-org/beta-feedback",
    FEEDBACK_DAILY_SUBMISSION_LIMIT: "50",
  };
  for (const name of [
    "0001_feedback.sql",
    "0002_feedback_reconciliation.sql",
    "0003_feedback_inbox.sql",
  ])
    database.exec(
      await readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
    );
  const post = (id: string, key = "a".repeat(64), feedback = bug) =>
    handleFeedback(
      new Request(service, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: JSON.stringify({ ...feedback, submissionId: id }),
      }),
      bindings,
    );
  const read = (id: string, key = "a".repeat(64)) =>
    handleFeedback(
      new Request(`${service}/${id}`, {
        headers: { Authorization: `Bearer ${key}` },
      }),
      bindings,
    );
  const due = () =>
    database.exec("UPDATE feedback_attempts SET next_attempt_at=0");
  return { database, bindings, post, read, due };
}

test("acceptance is durable before GitHub and parallel delivery publishes once", async () => {
  const { database, bindings, post, read } = await fixture();
  try {
    const id = randomUUID();
    let sends = 0;
    const github: GitHubIssues = {
      prepare: async () => "token",
      create: async (_token, payload) => {
        assert.deepEqual(payload, bug);
        sends++;
        return 42;
      },
      find: async () => {
        throw Error("Unexpected reconciliation");
      },
    };
    const repeated = await Promise.all([post(id), post(id)]);
    for (const response of repeated)
      assert.deepEqual(await response.json(), { state: "accepted" });
    assert.equal(sends, 0);
    assert.notEqual(
      database.prepare("SELECT payload FROM feedback_attempts").get()?.payload,
      null,
    );
    assert.equal((await read(id, "b".repeat(64))).status, 404);
    assert.equal(
      (await post(id, "a".repeat(64), { ...bug, title: "Different" })).status,
      409,
    );
    bindings.FEEDBACK_DAILY_SUBMISSION_LIMIT = "1";
    assert.deepEqual(await (await post(randomUUID())).json(), {
      state: "limited",
    });
    await Promise.all([
      deliverFeedback(bindings, () => github),
      deliverFeedback(bindings, () => github),
    ]);
    const saved = database
      .prepare("SELECT state, issue_number, payload FROM feedback_attempts")
      .get();
    assert.equal(saved?.state, "created");
    assert.equal(saved.issue_number, 42);
    assert.equal(saved.payload, null);
    assert.equal(sends, 1);
    assert.deepEqual(await (await read(id)).json(), { state: "accepted" });
    assert.deepEqual(await (await post(id)).json(), { state: "accepted" });
  } finally {
    database.close();
  }
});

test("the scheduled delivery retries known failures and reconciles an unknown result without reposting", async () => {
  const { database, bindings, post, read, due } = await fixture();
  try {
    let authorizations = 0,
      attempts = 0;
    let originalMarker = "";
    const pages: number[] = [];
    const github: GitHubIssues = {
      prepare: async () => {
        if (++authorizations === 1) throw Error("Token unavailable");
        return "token";
      },
      create: async (_token, _feedback, marker) => {
        attempts++;
        if (attempts === 1) return null;
        originalMarker = marker;
        throw Error("Provider response was lost");
      },
      find: async (_token, marker, _attemptedAt, page) => {
        assert.equal(marker, originalMarker);
        pages.push(page);
        return page === 1 ? { nextPage: 3 } : { issue: 19 };
      },
    };
    const id = randomUUID();
    assert.deepEqual(await (await post(id)).json(), { state: "accepted" });
    for (let run = 0; run < 5; run++) {
      due();
      await deliverFeedback(bindings, () => github);
      assert.deepEqual(await (await read(id)).json(), { state: "accepted" });
    }
    assert.equal(attempts, 2);
    assert.deepEqual(pages, [1, 3]);
    const result = database
      .prepare("SELECT issue_number,payload FROM feedback_attempts")
      .get();
    assert.equal(result?.issue_number, 19);
    assert.equal(result.payload, null);
  } finally {
    database.close();
  }
});
test("GitHub App is scoped to the public repository and submits literal feedback", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const marker = "<!-- fixture -->";
  const paths: string[] = [];
  const client = githubIssues({
    repository: "fixture-org/beta-feedback",
    appId: "25",
    installationId: "45",
    privateKey: privateKey.export({ format: "pem", type: "pkcs1" }).toString(),
    request: async (input, options) => {
      assert.equal(options?.redirect, "manual");
      const path = new URL(String(input)).pathname;
      paths.push(path);
      const body = JSON.parse(String(options?.body));
      if (path.endsWith("access_tokens")) {
        assert.deepEqual(body, {
          repositories: ["beta-feedback"],
          permissions: { issues: "write" },
        });
        return Response.json({ token: "installation" });
      }
      assert.equal(body.title, "[Suggestion] Rendering issue");
      assert.equal(body.body, `    @someone\n    <details>\n\n${marker}`);
      return Response.json(
        {
          number: 10,
          body: body.body,
          html_url: "https://github.com/fixture-org/beta-feedback/issues/10",
        },
        { status: 201 },
      );
    },
  });
  assert.equal(
    await client.create(
      await client.prepare(),
      {
        category: "suggestion",
        title: bug.title,
        description: "@someone\r<details>",
      },
      marker,
    ),
    10,
  );
  assert.deepEqual(paths, [
    "/app/installations/45/access_tokens",
    "/repos/fixture-org/beta-feedback/issues",
  ]);
});
