import { describe, expect, it, vi } from "vitest";
import {
  forgetIntent,
  migrateIntent,
  pendingIntent,
  rememberIntent,
} from "../web/src/intents";
import type { Operation, OperationRequest } from "../src/contracts/skills";
function storage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(name) {
      return values.get(name) ?? null;
    },
    key(index) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(name) {
      values.delete(name);
    },
    setItem(name, value) {
      values.set(name, value);
    },
  };
}
const action = (operationId: string): OperationRequest => ({
  operationId,
  action: "set_listing",
  packageId: "writing",
  expectedGeneration: 1,
  enabled: false,
});
describe("publication recovery across accounts and tabs", () => {
  it("keeps other publishers' requests without blocking the current publisher", () => {
    const browser = storage();
    rememberIntent(browser, "publisher-a", action("first"));
    expect(pendingIntent(browser, "publisher-b")).toBeNull();
    rememberIntent(browser, "publisher-b", action("second"));
    expect(pendingIntent(browser, "publisher-a")?.operationId).toBe("first");
    forgetIntent(browser, "publisher-b", "second");
    expect(pendingIntent(browser, "publisher-a")?.operationId).toBe("first");
  });
  it("retains simultaneous tab requests and removes only the completed identity", () => {
    const browser = storage();
    rememberIntent(browser, "publisher", action("first"));
    rememberIntent(browser, "publisher", action("second"));
    expect(pendingIntent(browser, "publisher", "first")?.operationId).toBe(
      "first",
    );
    forgetIntent(browser, "publisher", "first");
    expect(pendingIntent(browser, "publisher")?.operationId).toBe("second");
  });
  it("migrates an old retained request only for its original publisher", () => {
    const browser = storage();
    const request = action("original");
    browser.setItem("skill-worker.publication-intent", JSON.stringify(request));
    const original = {
      id: request.operationId,
      publisherId: "publisher-a",
    } as Operation;
    migrateIntent(browser, "publisher-b", [original]);
    expect(pendingIntent(browser, "publisher-b")).toBeNull();
    expect(browser.getItem("skill-worker.publication-intent")).not.toBeNull();
    migrateIntent(browser, "publisher-a", [original]);
    expect(pendingIntent(browser, "publisher-a")?.operationId).toBe("original");
    expect(browser.getItem("skill-worker.publication-intent")).toBeNull();
  });
});

it("rejects oversized archives before reading or allocating their contents", async () => {
  const { preparePackage } = await import("../web/src/prepare-package");
  const read = vi.fn();
  await expect(
    preparePackage({
      size: 33 * 1024 * 1024,
      arrayBuffer: read,
    } as unknown as File),
  ).rejects.toThrow("32 MiB");
  expect(read).not.toHaveBeenCalled();
});
