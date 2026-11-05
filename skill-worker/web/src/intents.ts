import {
  operationSchema,
  type Operation,
  type OperationRequest,
} from "../../src/contracts/skills";
const legacyKey = "skill-worker.publication-intent";
const intentPrefix = `${legacyKey}.`;
function publisherIntentPrefix(publisher: string) {
  return `${intentPrefix}${encodeURIComponent(publisher)}:`;
}
function intentStorageKey(publisher: string, operationId: string) {
  return `${publisherIntentPrefix(publisher)}${operationId}`;
}
function parseIntent(value: string | null): OperationRequest | null {
  try {
    return value ? operationSchema.parse(JSON.parse(value)) : null;
  } catch {
    return null;
  }
}
export function rememberIntent(
  storage: Storage,
  publisher: string,
  request: OperationRequest,
) {
  storage.setItem(
    intentStorageKey(publisher, request.operationId),
    JSON.stringify(request),
  );
}
export function pendingIntents(
  storage: Storage,
  publisher: string,
): OperationRequest[] {
  const names = Array.from({ length: storage.length }, (_, index) =>
    storage.key(index),
  )
    .filter(
      (name): name is string =>
        name !== null && name.startsWith(publisherIntentPrefix(publisher)),
    )
    .sort();
  const requests: OperationRequest[] = [];
  for (const name of names) {
    const request = parseIntent(storage.getItem(name));
    if (request && name === intentStorageKey(publisher, request.operationId))
      requests.push(request);
  }
  return requests;
}
export function pendingIntent(
  storage: Storage,
  publisher: string,
  preferredId?: string,
): OperationRequest | null {
  const requests = pendingIntents(storage, publisher);
  return (
    requests.find((request) => request.operationId === preferredId) ??
    requests[0] ??
    null
  );
}
export function forgetIntent(
  storage: Storage,
  publisher: string,
  operationId: string,
) {
  storage.removeItem(intentStorageKey(publisher, operationId));
}
// Older releases retained one unscoped request. Resolve its owner against a loaded server snapshot before moving it.
export function migrateIntent(
  storage: Storage,
  publisher: string,
  operations: Operation[],
) {
  const request = parseIntent(storage.getItem(legacyKey));
  if (!request) return;
  const original = operations.find(
    (operation) => operation.id === request.operationId,
  );
  if (original && original.publisherId !== publisher) return;
  rememberIntent(storage, publisher, request);
  storage.removeItem(legacyKey);
}
