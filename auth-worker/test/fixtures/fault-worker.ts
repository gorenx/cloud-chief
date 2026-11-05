import { createApp } from "../../src/app";
import type { Env } from "../../src/types";

const app = createApp();
// Only the isolated acceptance configuration references this entry point.
export default {
  fetch(request: Request, env: Env, execution: ExecutionContext) {
    const fault = request.headers.get("x-fixture-fault");
    const database = env.DB;
    const db = new Proxy(database, {
      get(target, property) {
        if (property === "batch" && fault)
          return async (statements: D1PreparedStatement[]) => {
            if (fault === "before") throw Error("Injected batch failure");
            if (fault === "partial")
              return database.batch([
                ...statements.slice(0, 2),
                database.prepare("SELECT * FROM absent_failure_fixture"),
                ...statements.slice(2),
              ]);
            const result = await database.batch(statements);
            if (fault === "reply") throw Error("Injected lost batch reply");
            return result;
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return app.fetch(request, { ...env, DB: db }, execution);
  },
};
