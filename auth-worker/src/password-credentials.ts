import type { DBAdapter } from "better-auth/adapters";
import { APIError } from "better-auth/api";
import { generateId } from "@better-auth/core/utils/id";

type Credential = {
  id: string;
  userId: string;
  providerId: string;
  password: string | null;
};
function credential(value: unknown): value is Credential {
  return (
    !!value &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string" &&
    "userId" in value &&
    typeof value.userId === "string" &&
    "providerId" in value &&
    value.providerId === "credential" &&
    "password" in value &&
    (value.password === null || typeof value.password === "string")
  );
}
function conflict(): never {
  throw new APIError("CONFLICT", {
    code: "CREDENTIAL_CONFLICT",
    message: "The account credentials changed. Sign in again before retrying.",
  });
}

// One instance belongs to one request. The SDK owns hashing and verification;
// this adapter owns the atomic password/revocation commit in the fixed D1 schema.
export function passwordCredentials(
  native: DBAdapter,
  db: D1Database,
  reset: boolean,
): DBAdapter {
  const observed = new Map<string, Credential>();
  function remember(value: unknown) {
    if (credential(value) && !observed.has(value.id))
      observed.set(value.id, { ...value });
  }
  async function commit(
    row: Credential,
    password: string,
    write: D1PreparedStatement,
  ) {
    const now = Date.now();
    const condition =
      'EXISTS (SELECT 1 FROM "account" WHERE id=? AND "userId"=? AND "providerId"=\'credential\' AND password=?)';
    const results = await db.batch([
      write,
      db
        .prepare(
          `INSERT INTO oauth_revocations(user_id,generation,revoked_at) SELECT ?,1,? WHERE ${condition} ON CONFLICT(user_id) DO UPDATE SET generation=generation+1,revoked_at=MAX(oauth_revocations.revoked_at,excluded.revoked_at)`,
        )
        .bind(row.userId, now, row.id, row.userId, password),
      db
        .prepare(
          `UPDATE "oauthRefreshToken" SET revoked=? WHERE "userId"=? AND revoked IS NULL AND ${condition}`,
        )
        .bind(now, row.userId, row.id, row.userId, password),
      db
        .prepare(`DELETE FROM "session" WHERE "userId"=? AND ${condition}`)
        .bind(row.userId, row.id, row.userId, password),
    ]);
    if (results[0].meta.changes !== 1) conflict();
  }
  async function updatePassword(input: Parameters<DBAdapter["update"]>[0]) {
    const rows = await native.findMany<Credential>({
      model: "account",
      where: input.where,
    });
    if (rows.length !== 1 || !credential(rows[0])) conflict();
    const row = observed.get(rows[0].id) ?? rows[0];
    const password = input.update.password as string;
    await commit(
      row,
      password,
      db
        .prepare(
          'UPDATE "account" SET password=?,"updatedAt"=? WHERE id=? AND "userId"=? AND "providerId"=\'credential\' AND password IS ?',
        )
        .bind(password, Date.now(), row.id, row.userId, row.password),
    );
    return native.findOne({
      model: "account",
      where: [{ field: "id", value: row.id }],
    });
  }
  const secured: DBAdapter = {
    ...native,
    async findOne<T>(input: Parameters<DBAdapter["findOne"]>[0]) {
      const result = await native.findOne<T>(input);
      if (input.model === "account") remember(result);
      if (
        input.model === "user" &&
        result &&
        typeof result === "object" &&
        "account" in result &&
        Array.isArray(result.account)
      )
        result.account.forEach(remember);
      return result;
    },
    async findMany<T>(input: Parameters<DBAdapter["findMany"]>[0]) {
      const results = await native.findMany<T>(input);
      if (input.model === "account") results.forEach(remember);
      return results;
    },
    async update<T>(input: Parameters<DBAdapter["update"]>[0]) {
      if (
        input.model === "account" &&
        typeof input.update.password === "string"
      )
        return updatePassword(input) as Promise<T | null>;
      return native.update<T>(input);
    },
    async updateMany(input) {
      if (
        input.model === "account" &&
        typeof input.update.password === "string"
      ) {
        await updatePassword(input);
        return 1;
      }
      return native.updateMany(input);
    },
    async create<T extends Record<string, any>, R = T>(input: {
      model: string;
      data: Omit<T, "id">;
      select?: string[];
      forceAllowId?: boolean;
    }) {
      if (input.model === "session") {
        const verified = [...observed.values()].find(
          (row) => row.userId === input.data.userId,
        );
        const created = await native.create<T, R>(input);
        if (verified) {
          const current = await native.findOne<Credential>({
            model: "account",
            where: [{ field: "id", value: verified.id }],
          });
          if (!current || current.password !== verified.password) {
            if (
              created &&
              typeof created === "object" &&
              "id" in created &&
              typeof created.id === "string"
            )
              await native.delete({
                model: "session",
                where: [{ field: "id", value: created.id }],
              });
            conflict();
          }
        }
        return created;
      }
      if (
        !reset ||
        input.model !== "account" ||
        input.data.providerId !== "credential" ||
        typeof input.data.password !== "string"
      )
        return native.create<T, R>(input);
      const row = { ...input.data, id: generateId(), providerId: "credential" };
      if (!credential(row) || typeof input.data.accountId !== "string")
        conflict();
      await commit(
        row,
        row.password!,
        db
          .prepare(
            'INSERT INTO "account" (id,"accountId","userId","providerId",password,"createdAt","updatedAt") SELECT ?,?,?,\'credential\',?,?,? WHERE NOT EXISTS (SELECT 1 FROM "account" WHERE "userId"=? AND "providerId"=\'credential\')',
          )
          .bind(
            row.id,
            input.data.accountId,
            row.userId,
            row.password,
            Date.now(),
            Date.now(),
            row.userId,
          ),
      );
      return native.findOne({
        model: "account",
        where: [{ field: "id", value: row.id }],
        select: input.select,
      }) as Promise<R>;
    },
    // Preserve request snapshots when the native adapter opens its transaction scope.
    transaction: async (action) =>
      native.transaction(async () => action(secured)),
  };
  return secured;
}
