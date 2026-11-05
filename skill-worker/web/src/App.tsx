import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Plus,
  RefreshCw,
  LogOut,
  ArrowUpRight,
  ArrowLeft,
  Check,
  Clock,
  PackageOpen,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  type Operation,
  type OperationRequest,
  type SkillPackage,
} from "../../src/contracts/skills";
import { api, ApiError, operations, type Catalog } from "./api";
import { PublishForm } from "./PublishForm";
import { preparePackage } from "./prepare-package";

import {
  forgetIntent,
  migrateIntent,
  pendingIntent,
  pendingIntents,
  rememberIntent,
} from "./intents";
function date(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
export function App() {
  const [session, setSession] = useState<{ subject: string } | null>(null);
  const [checking, setChecking] = useState(true);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [section, setSection] = useState<"packages" | "operations">("packages");
  const [publishing, setPublishing] = useState<"new" | "version" | null>(null);
  const [publishTarget, setPublishTarget] = useState<SkillPackage | undefined>(
    undefined,
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [intent, setIntent] = useState<OperationRequest | null>(null);
  const [receipt, setReceipt] = useState<Operation | null>(null);
  const queryGeneration = useRef(0);
  // Owns submission exclusion; busy is its React presentation state.
  const actionPending = useRef(false);
  const refresh = useCallback(async () => {
    const generation = ++queryGeneration.current;
    setLoading(true);
    try {
      const next = await api<Catalog>("/admin/v1/catalog");
      if (generation !== queryGeneration.current) return;
      setCatalog(next);
      setSelected((current) =>
        next.packages.some((p) => p.id === current)
          ? current
          : (next.packages[0]?.id ?? null),
      );
    } catch (e) {
      if (generation === queryGeneration.current) {
        setError((e as Error).message);
        if (
          e instanceof ApiError &&
          (e.status === 401 || e.code === "publisher_changed")
        ) {
          queryGeneration.current++;
          setSession(null);
          setCatalog(null);
        }
      }
    } finally {
      if (generation === queryGeneration.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    let current = true;
    api<{ subject: string }>("/admin/v1/session")
      .then((value) => {
        if (current) {
          setSession(value);
          void refresh();
        }
      })
      .catch((e) => {
        if (current && (!(e instanceof ApiError) || e.status !== 401))
          setError(e.message);
      })
      .finally(() => {
        if (current) setChecking(false);
      });
    return () => {
      current = false;
      queryGeneration.current++;
    };
  }, [refresh]);
  useEffect(() => {
    if (!session) {
      setIntent(null);
      setReceipt(null);
      return;
    }
    try {
      if (catalog)
        migrateIntent(localStorage, session.subject, catalog.operations);
    } catch {
      setError(
        "Browser storage is unavailable. Allow site storage to recover the original operation.",
      );
    }
    const synchronize = () => {
      try {
        const pending = pendingIntents(localStorage, session.subject);
        setIntent((current) =>
          pending.some(
            (request) => request.operationId === current?.operationId,
          )
            ? current
            : (pending[0] ?? null),
        );
      } catch {
        setError(
          "Browser storage is unavailable. Allow site storage to recover the original operation.",
        );
      }
    };
    synchronize();
    window.addEventListener("storage", synchronize);
    return () => window.removeEventListener("storage", synchronize);
  }, [session?.subject, catalog]);
  function remember(request: OperationRequest) {
    if (!session) throw Error("Sign in before preparing a publication.");
    rememberIntent(localStorage, session.subject, request);
    setIntent(request);
    setReceipt(null);
  }
  function clearIntent(operationId: string) {
    if (!session) return;
    forgetIntent(localStorage, session.subject, operationId);
    setIntent(pendingIntent(localStorage, session.subject));
    setReceipt(null);
  }
  async function run(action: () => Promise<void>) {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
      if (
        e instanceof ApiError &&
        (e.status === 401 || e.code === "publisher_changed")
      ) {
        queryGeneration.current++;
        setSession(null);
        setCatalog(null);
      }
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  async function reconcile() {
    if (!intent) return;
    await run(async () => {
      const outcome = await operations.inspect(intent.operationId);
      setReceipt(outcome);
      await refresh();
      if (outcome.state === "completed" || outcome.state === "cancelled") {
        clearIntent(intent.operationId);
        setNotice(
          outcome.state === "completed"
            ? "The original operation is complete. The published result has been retained."
            : "The original operation was cancelled.",
        );
      }
    });
  }
  async function publish(request: OperationRequest, blob: Blob) {
    await run(async () => {
      remember(request);
      let result = await operations.prepare(request, session!.subject);
      setReceipt(result);
      if (result.state === "prepared") {
        result = await operations.upload(
          request.operationId,
          blob,
          session!.subject,
        );
        setReceipt(result);
      }
      if (result.state !== "completed") {
        result = await operations.commit(request.operationId, session!.subject);
        setReceipt(result);
      }
      if (result.state === "completed") {
        clearIntent(request.operationId);
        setPublishing(null);
        setNotice(
          "Release published. Its immutable package and publication receipt are retained.",
        );
        await refresh();
      }
    });
  }
  async function resume(file?: File) {
    if (!intent) return;
    await run(async () => {
      let current: Operation;
      try {
        current = await operations.inspect(intent.operationId);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404)
          current = await operations.prepare(intent, session!.subject);
        else throw e;
      }
      if (current.state === "cancelled") {
        clearIntent(intent.operationId);
        return;
      }
      if (current.state === "prepared" && intent.action === "publish_release") {
        if (!file)
          throw Error(
            "Choose the original ZIP to resume this retained operation.",
          );
        const prepared = await preparePackage(file);
        if (prepared.artifact.sha256 !== intent.manifest.artifact.sha256)
          throw Error(
            "This ZIP does not match the original prepared package. The original operation has been kept.",
          );
        current = await operations.upload(
          intent.operationId,
          prepared.blob,
          session!.subject,
        );
      }
      if (current.state !== "completed")
        current = await operations.commit(intent.operationId, session!.subject);
      setReceipt(current);
      if (current.state === "completed") {
        clearIntent(intent.operationId);
        setPublishing(null);
        setNotice("The original operation completed successfully.");
        await refresh();
      }
    });
  }
  async function change(request: OperationRequest) {
    await run(async () => {
      remember(request);
      await operations.prepare(request, session!.subject);
      const outcome = await operations.commit(
        request.operationId,
        session!.subject,
      );
      setReceipt(outcome);
      if (outcome.state === "completed") {
        clearIntent(request.operationId);
        setNotice("Package settings updated.");
        await refresh();
      }
    });
  }
  async function login(e: React.FormEvent) {
    e.preventDefault();
    await run(async () => {
      const user = await api<{ subject: string }>("/admin/auth/sign-in", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      setPassword("");
      setSession(user);
      await refresh();
    });
  }
  const pkg = catalog?.packages.find((p) => p.id === selected);
  const releases =
    catalog?.releases.filter((r) => r.packageId === selected) ?? [];
  const filtered =
    catalog?.packages.filter((p) =>
      `${p.title} ${p.slug} ${p.category}`
        .toLowerCase()
        .includes(search.toLowerCase()),
    ) ?? [];
  if (checking)
    return (
      <main className="login-screen">
        <p role="status">Checking your existing account session…</p>
      </main>
    );
  if (!session)
    return (
      <main className="login-screen">
        <div className="login-panel">
          <div className="brand">
            <BookOpen size={27} />
            <strong>Skill</strong>
            <span>Impact publishing</span>
          </div>
          <h1>Sign in to publish</h1>
          <p>
            Sign in with your existing Auth account. Publishing is restricted to
            the configured maintainers.
          </p>
          <form onSubmit={login}>
            <label>
              Email
              <input
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
              <ArrowUpRight size={17} />
            </button>
          </form>
          <a className="recovery-link" href="/admin/auth/recovery">
            Forgot password?
          </a>
          <p className="login-note">
            <ShieldCheck size={16} />
            Accounts are managed by your existing Auth service.
          </p>
        </div>
      </main>
    );
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" onClick={(e) => e.preventDefault()}>
          <BookOpen size={26} />
          <strong>Skill</strong>
        </a>
        <p className="sidebar-description">Impact publishing</p>
        <nav aria-label="Management navigation">
          <button
            className={section === "packages" ? "active" : ""}
            disabled={busy}
            onClick={() => {
              setSection("packages");
              setPublishing(null);
            }}
          >
            <PackageOpen size={18} />
            Packages<span>{catalog?.packages.length ?? 0}</span>
          </button>
          <button
            className={section === "operations" ? "active" : ""}
            disabled={busy}
            onClick={() => {
              setSection("operations");
              setPublishing(null);
            }}
          >
            <Clock size={18} />
            Operations
          </button>
        </nav>
        <div className="sidebar-bottom">
          <p>
            <ShieldCheck size={15} />
            Publisher access
          </p>
          <code title={session.subject}>{session.subject}</code>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                try {
                  await api("/admin/auth/sign-out", { method: "POST" });
                } finally {
                  queryGeneration.current++;
                  setSession(null);
                  setCatalog(null);
                  setPassword("");
                }
              })
            }
          >
            <LogOut size={16} />
            Sign out
          </button>
        </div>
      </aside>
      <main className="workspace">
        <header className="page-header">
          <div>
            <h1>
              {section === "operations"
                ? "Publication operations"
                : "Skill packages"}
            </h1>
            <p>
              {section === "operations"
                ? "Inspect original requests and their durable outcomes."
                : "Manage packages, release history and catalog availability."}
            </p>
          </div>
          <div className="header-actions">
            <button
              className="icon-button"
              aria-label="Refresh catalog"
              disabled={busy || loading}
              onClick={() => void refresh()}
            >
              <RefreshCw size={18} />
            </button>
            {section === "packages" && (
              <button
                className="primary"
                disabled={busy || Boolean(intent)}
                onClick={() => {
                  setPublishTarget(undefined);
                  setPublishing("new");
                }}
              >
                <Plus size={17} />
                Publish package
              </button>
            )}
          </div>
        </header>
        {error && (
          <div className="feedback error" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className="feedback success" role="status">
            <Check size={17} />
            {notice}
          </div>
        )}
        {intent && (
          <section className="recovery" aria-label="Retained operation">
            <div>
              <strong>Original operation retained</strong>
              <p>
                Reconcile the result before starting another change.{" "}
                {receipt?.id === intent.operationId
                  ? `Current state: ${receipt.state}.`
                  : "The last response may be unknown."}
              </p>
              <code>{intent.operationId}</code>
            </div>
            <div className="recovery-actions">
              <button disabled={busy} onClick={() => void reconcile()}>
                Check status
              </button>
              {intent.action === "publish_release" &&
              (receipt?.id !== intent.operationId ||
                receipt.state !== "verified") &&
              (receipt?.id !== intent.operationId ||
                receipt.state !== "completed") ? (
                <label className="button">
                  Resume with original ZIP
                  <input
                    type="file"
                    accept=".zip"
                    disabled={busy}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void resume(f);
                    }}
                  />
                </label>
              ) : (
                <button disabled={busy} onClick={() => void resume()}>
                  Complete original action
                </button>
              )}
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    let result: Operation;
                    try {
                      result = await operations.cancel(
                        intent.operationId,
                        session!.subject,
                      );
                    } catch (e) {
                      if (e instanceof ApiError && e.status === 404) {
                        await operations.prepare(intent, session!.subject);
                        result = await operations.cancel(
                          intent.operationId,
                          session!.subject,
                        );
                      } else throw e;
                    }
                    setReceipt(result);
                    if (
                      result.state === "completed" ||
                      result.state === "cancelled"
                    ) {
                      clearIntent(intent.operationId);
                      await refresh();
                      setNotice(
                        result.state === "completed"
                          ? "The original action already completed."
                          : "Operation cancelled. No new release was published.",
                      );
                    }
                  })
                }
              >
                Cancel operation
              </button>
            </div>
          </section>
        )}
        {section === "operations" ? (
          <section className="operation-list">
            <div className="table-head">
              <span>Action / identity</span>
              <span>State</span>
              <span>Updated</span>
            </div>
            {catalog?.operations.length ? (
              catalog.operations.map((o) => (
                <article className="operation-row" key={o.id}>
                  <div>
                    <strong>{o.request.action.replaceAll("_", " ")}</strong>
                    <code>{o.id}</code>
                  </div>
                  <span className={`status ${o.state}`}>{o.state}</span>
                  <time>{date(o.updatedAt)}</time>
                </article>
              ))
            ) : (
              <div className="empty">
                <Clock />
                <h2>No operations yet</h2>
                <p>Publication and management receipts will appear here.</p>
              </div>
            )}
          </section>
        ) : publishing ? (
          <>
            <button
              className="back-button"
              disabled={busy}
              onClick={() => setPublishing(null)}
            >
              <ArrowLeft size={16} /> Back to packages
            </button>
            <PublishForm
              key={publishing === "new" ? "new" : publishTarget?.id}
              target={publishing === "version" ? publishTarget : undefined}
              pending={busy || Boolean(intent)}
              onPublish={publish}
            />
          </>
        ) : (
          <div className="catalog-layout">
            <section className="package-list" aria-label="Published packages">
              <label className="search">
                <Search size={17} />
                <input
                  aria-label="Search packages"
                  placeholder="Search packages"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="list-caption">
                <span>Package</span>
                <span>Visibility</span>
              </div>
              {loading && !catalog ? (
                <p className="empty" role="status">
                  Loading packages…
                </p>
              ) : filtered.length ? (
                filtered.map((p) => (
                  <button
                    key={p.id}
                    className={`package-row ${selected === p.id ? "selected" : ""}`}
                    disabled={busy}
                    onClick={() => setSelected(p.id)}
                  >
                    <span>
                      <strong>{p.title}</strong>
                      <small>
                        {p.slug} · {p.category}
                      </small>
                    </span>
                    <span
                      className={`status ${p.listed ? "listed" : "unlisted"}`}
                    >
                      {p.listed ? "Listed" : "Unlisted"}
                    </span>
                  </button>
                ))
              ) : (
                <div className="empty">
                  <PackageOpen size={30} />
                  <h2>
                    {search
                      ? "No matching packages"
                      : "Your catalog starts here"}
                  </h2>
                  <p>
                    {search
                      ? "Try another package name or category."
                      : "Publish your first package to make a fixed release available to Impact."}
                  </p>
                  {!search && (
                    <button
                      disabled={Boolean(intent) || busy}
                      onClick={() => {
                        setPublishTarget(undefined);
                        setPublishing("new");
                      }}
                    >
                      Publish a package
                    </button>
                  )}
                </div>
              )}
            </section>
            <section className="package-detail" aria-label="Package details">
              {pkg ? (
                <>
                  <div className="detail-heading">
                    <span
                      className={`status ${pkg.listed ? "listed" : "unlisted"}`}
                    >
                      {pkg.listed ? "Publicly listed" : "Not listed"}
                    </span>
                    <h2>{pkg.title}</h2>
                    <p>{pkg.summary}</p>
                    <code>{pkg.id}</code>
                  </div>
                  <div className="detail-actions">
                    <button
                      disabled={busy || Boolean(intent)}
                      onClick={() => {
                        setPublishTarget(pkg);
                        setPublishing("version");
                      }}
                    >
                      <Plus size={16} />
                      New version
                    </button>
                    <button
                      disabled={busy || Boolean(intent)}
                      onClick={() =>
                        void change({
                          operationId: crypto.randomUUID(),
                          action: "set_listing",
                          packageId: pkg.id,
                          expectedGeneration: pkg.generation,
                          enabled: !pkg.listed,
                        })
                      }
                    >
                      {pkg.listed ? "Unlist package" : "List package"}
                    </button>
                  </div>
                  <div className="section-heading">
                    <h3>Release history</h3>
                    <p>
                      Each archive is immutable. Downloads require a signed-in
                      account.
                    </p>
                  </div>
                  <div className="release-list">
                    {releases.map((r) => (
                      <article className="release" key={r.id}>
                        <div className="release-header">
                          <strong>v{r.version}</strong>
                          {pkg.recommendedReleaseId === r.id && (
                            <span className="status listed">Recommended</span>
                          )}
                          <time>{date(r.publishedAt)}</time>
                        </div>
                        <p>
                          {r.manifest.notes || "No release notes supplied."}
                        </p>
                        <small>
                          {r.manifest.skills.length}{" "}
                          {r.manifest.skills.length === 1 ? "skill" : "skills"}{" "}
                          · {(r.artifactSize / 1024).toFixed(1)} KiB ·{" "}
                          {r.manifest.license}
                        </small>
                        <details>
                          <summary>Manifest and compatibility</summary>
                          <p>
                            Impact ≥ {r.manifest.minImpactVersion} ·{" "}
                            {r.manifest.platforms.join(", ")}
                          </p>
                          <p>
                            {r.manifest.runtime ||
                              "No additional runtime declared."}
                          </p>
                          <ul>
                            {r.manifest.skills.map((s) => (
                              <li key={s.key}>
                                <strong>{s.name}</strong>
                                <p>{s.description}</p>
                              </li>
                            ))}
                          </ul>
                          <code className="digest">
                            SHA-256 {r.artifactDigest}
                          </code>
                        </details>
                        <div className="release-actions">
                          {pkg.recommendedReleaseId !== r.id &&
                            r.downloadable && (
                              <button
                                disabled={busy || Boolean(intent)}
                                onClick={() =>
                                  void change({
                                    operationId: crypto.randomUUID(),
                                    action: "set_recommended_release",
                                    packageId: pkg.id,
                                    releaseId: r.id,
                                    expectedGeneration: pkg.generation,
                                  })
                                }
                              >
                                Recommend version
                              </button>
                            )}
                          <button
                            disabled={
                              busy ||
                              Boolean(intent) ||
                              (r.downloadable &&
                                pkg.listed &&
                                pkg.recommendedReleaseId === r.id)
                            }
                            onClick={() =>
                              void change({
                                operationId: crypto.randomUUID(),
                                action: "set_release_availability",
                                packageId: pkg.id,
                                releaseId: r.id,
                                expectedGeneration: pkg.generation,
                                enabled: !r.downloadable,
                              })
                            }
                          >
                            {r.downloadable
                              ? "Disable new downloads"
                              : "Enable downloads"}
                          </button>
                        </div>
                        {r.downloadable &&
                          pkg.listed &&
                          pkg.recommendedReleaseId === r.id && (
                            <p className="muted">
                              Unlist the package or recommend another version
                              before disabling its current release.
                            </p>
                          )}
                      </article>
                    ))}
                  </div>
                </>
              ) : (
                <div className="empty detail-empty">
                  <BookOpen size={30} />
                  <h2>Select a package</h2>
                  <p>
                    Versions, compatibility and publication controls appear
                    here.
                  </p>
                </div>
              )}
            </section>
          </div>
        )}
        <footer>
          Skill Worker · Official catalog management
          <span>Cloud publication does not change installed versions.</span>
        </footer>
      </main>
    </div>
  );
}
