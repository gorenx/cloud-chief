import {
  isFeedbackReceiptKey,
  isFeedbackSubmissionId,
  isProductFeedbackVersion,
  parseProductFeedbackDraft,
  productFeedbackLimits,
  productFeedbackPath,
  readProductFeedbackJSON,
  type ProductFeedbackReceipt,
} from "./feedback-http";
import {
  githubIssues,
  type GitHubFeedback,
  type GitHubIssues,
} from "./github-issues";

const utcDayMs = 86_400_000;
const deliveryBatchSize = 10;
const deliveryLeaseMs = 120_000;
const retryDelayMs = 300_000;

type FeedbackRow = {
  submission_id: string;
  key_digest: string;
  fingerprint: string;
  attempted_at: number;
  state: "pending" | "created" | "rejected";
  payload: string | null;
  dispatch_at: number | null;
  next_attempt_at: number;
  reconciliation_page: number;
};

interface FeedbackStatement {
  bind(...parameters: (number | string | null)[]): FeedbackStatement;
  first<Row>(): Promise<Row | null>;
  run(): Promise<{ meta: { changes: number } }>;
}

type FeedbackBindings = {
  FEEDBACK: { prepare(query: string): FeedbackStatement };
  FEEDBACK_LIMIT: {
    limit(request: { key: string }): Promise<{ success: boolean }>;
  };
  GITHUB_APP_ID: string;
  GITHUB_INSTALLATION_ID: string;
  GITHUB_PRIVATE_KEY: string;
  GITHUB_REPOSITORY: string;
  FEEDBACK_DAILY_SUBMISSION_LIMIT: string;
};

type BackgroundWork = { waitUntil(promise: Promise<unknown>): void };

function receipt(payload: ProductFeedbackReceipt) {
  return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
}

function problem(status: number) {
  return new Response(null, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function digest(value: string) {
  return Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  ).toString("hex");
}

function received(row: FeedbackRow) {
  if (row.state === "rejected") return receipt({ state: "rejected" });
  return receipt({
    state:
      row.state === "created" || row.payload !== null ? "accepted" : "pending",
  });
}

export async function handleFeedback(
  request: Request,
  bindings: FeedbackBindings,
  onAccepted?: () => void,
) {
  const pathname = new URL(request.url).pathname;
  const lookupId = pathname.slice(productFeedbackPath.length + 1);
  const lookup =
    request.method === "GET" &&
    pathname.startsWith(`${productFeedbackPath}/`) &&
    isFeedbackSubmissionId(lookupId);
  const submission =
    request.method === "POST" && pathname === productFeedbackPath;
  if (!lookup && !submission) return problem(404);
  const authorization = request.headers.get("Authorization");
  const receiptKey = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : null;
  if (!isFeedbackReceiptKey(receiptKey)) return problem(401);

  try {
    const rate = await bindings.FEEDBACK_LIMIT.limit({
      key: request.headers.get("CF-Connecting-IP") ?? "unavailable",
    });
    if (!rate.success) return receipt({ state: "limited" });
    const keyDigest = await digest(receiptKey);
    const database = bindings.FEEDBACK;
    const find = (submissionId: string) =>
      database
        .prepare("SELECT * FROM feedback_attempts WHERE submission_id = ?")
        .bind(submissionId)
        .first<FeedbackRow>();
    if (lookup) {
      const row = await find(lookupId);
      if (!row) return receipt({ state: "missing" });
      return row.key_digest === keyDigest ? received(row) : problem(404);
    }

    const parsed = (await readProductFeedbackJSON(
      request.body,
      productFeedbackLimits.requestBytes,
    ).catch(() => null)) as {
      submissionId?: unknown;
      version?: unknown;
    } | null;
    const submissionId = parsed?.submissionId;
    if (!isFeedbackSubmissionId(submissionId)) return problem(400);
    let feedback;
    try {
      feedback = parseProductFeedbackDraft(parsed);
    } catch {
      return problem(400);
    }
    const version = parsed?.version;
    if (
      feedback.category === "bug"
        ? !isProductFeedbackVersion(version)
        : version !== undefined
    )
      return problem(400);
    const payload = JSON.stringify({
      ...feedback,
      version: typeof version === "string" ? version : undefined,
    });
    const fingerprint = await digest(payload);

    async function replay(row: FeedbackRow) {
      if (row.key_digest !== keyDigest || row.fingerprint !== fingerprint)
        return problem(409);
      if (row.state === "pending" && row.payload === null) {
        await database
          .prepare(
            "UPDATE feedback_attempts SET payload = ? WHERE submission_id = ? AND state = 'pending' AND payload IS NULL",
          )
          .bind(payload, row.submission_id)
          .run();
        onAccepted?.();
        return receipt({ state: "accepted" });
      }
      return received(row);
    }
    const previous = await find(submissionId);
    if (previous) return replay(previous);
    const dailyLimit = bindings.FEEDBACK_DAILY_SUBMISSION_LIMIT;
    const quota = Number(dailyLimit);
    if (!/^[1-9]\d*$/.test(dailyLimit) || !Number.isSafeInteger(quota))
      return problem(503);
    const now = Date.now();
    const dayStart = Math.floor(now / utcDayMs) * utcDayMs;
    const stored = await database
      .prepare(
        `INSERT INTO feedback_attempts (submission_id, key_digest, fingerprint, attempted_at, state, payload)
       SELECT ?, ?, ?, ?, 'pending', ?
       WHERE (SELECT COUNT(*) FROM feedback_attempts WHERE attempted_at >= ?) < ?
       ON CONFLICT(submission_id) DO NOTHING`,
      )
      .bind(submissionId, keyDigest, fingerprint, now, payload, dayStart, quota)
      .run();
    if (stored.meta.changes > 0) {
      onAccepted?.();
      return receipt({ state: "accepted" });
    }
    const concurrent = await find(submissionId);
    return concurrent ? replay(concurrent) : receipt({ state: "limited" });
  } catch {
    return problem(503);
  }
}

export async function deliverFeedback(
  bindings: FeedbackBindings,
  issues: () => GitHubIssues,
) {
  const database = bindings.FEEDBACK;
  let github: GitHubIssues | undefined;
  let token: string | undefined;

  for (let i = 0; i < deliveryBatchSize; i++) {
    const now = Date.now();
    const row = await database
      .prepare(
        `SELECT * FROM feedback_attempts WHERE state = 'pending' AND next_attempt_at <= ?
       ORDER BY next_attempt_at, attempted_at LIMIT 1`,
      )
      .bind(now)
      .first<FeedbackRow>();
    if (!row) return;
    const lease = now + deliveryLeaseMs;
    const admitted = await database
      .prepare(
        `UPDATE feedback_attempts SET next_attempt_at = ?
       WHERE submission_id = ? AND state = 'pending' AND next_attempt_at = ?`,
      )
      .bind(lease, row.submission_id, row.next_attempt_at)
      .run();
    if (!admitted.meta.changes) continue;

    let dispatch = row.dispatch_at;
    let page = row.reconciliation_page;
    let issue: number | null = null;
    try {
      github ??= issues();
      token ??= await github.prepare();
      const marker = `<!-- impact-feedback:${row.submission_id}:${await digest(`marker:${row.key_digest}`)} -->`;
      if (dispatch !== null) {
        const result = await github.find(token, marker, dispatch, page);
        if ("issue" in result) issue = result.issue;
        else page = result.nextPage;
      } else if (row.payload !== null) {
        const payload = JSON.parse(row.payload) as GitHubFeedback;
        const dispatchAt = Date.now();
        const dispatched = await database
          .prepare(
            `UPDATE feedback_attempts SET dispatch_at = ?
           WHERE submission_id = ? AND state = 'pending' AND dispatch_at IS NULL AND next_attempt_at = ?`,
          )
          .bind(dispatchAt, row.submission_id, lease)
          .run();
        if (!dispatched.meta.changes) continue;
        dispatch = dispatchAt;
        issue = await github.create(token, payload, marker);
        if (issue === null) dispatch = null;
      }
    } catch {
      console.warn("Feedback delivery is awaiting retry or reconciliation.");
    }

    if (issue !== null) {
      await database
        .prepare(
          `UPDATE feedback_attempts SET state = 'created', issue_number = ?, payload = NULL
         WHERE submission_id = ? AND state = 'pending' AND dispatch_at = ?`,
        )
        .bind(issue, row.submission_id, dispatch)
        .run();
    } else {
      await database
        .prepare(
          `UPDATE feedback_attempts SET next_attempt_at = ?, dispatch_at = ?, reconciliation_page = ?
         WHERE submission_id = ? AND state = 'pending' AND next_attempt_at = ?`,
        )
        .bind(
          Date.now() + retryDelayMs,
          dispatch,
          page,
          row.submission_id,
          lease,
        )
        .run();
      if (!token) return;
    }
  }
}

function publish(bindings: FeedbackBindings) {
  return deliverFeedback(bindings, () =>
    githubIssues({
      repository: bindings.GITHUB_REPOSITORY,
      appId: bindings.GITHUB_APP_ID,
      installationId: bindings.GITHUB_INSTALLATION_ID,
      privateKey: bindings.GITHUB_PRIVATE_KEY,
    }),
  );
}

export default {
  fetch(request: Request, bindings: FeedbackBindings, work: BackgroundWork) {
    return handleFeedback(request, bindings, () =>
      work.waitUntil(publish(bindings)),
    );
  },
  scheduled(_event: unknown, bindings: FeedbackBindings, work: BackgroundWork) {
    work.waitUntil(publish(bindings));
  },
};
