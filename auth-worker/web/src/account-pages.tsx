import { useEffect, useState } from "react";
import { Button, Heading, Link as TextLink, Text } from "@radix-ui/themes";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { LogOut, ArrowUpRight, KeyRound } from "lucide-react";
import { authClient } from "./auth-client";
import { useCopy } from "./copy";
import { Feedback, Pending, usePageLifetime } from "./controls";
import { passwordPath } from "../../contracts/passwords";

import { creationDesktop } from "../../contracts/creation-desktop";

function GoogleAccountLink({ userId }: { userId: string }) {
  const { copy } = useCopy();
  const [status, setStatus] = useState<
    "loading" | "linked" | "unlinked" | "unavailable"
  >("loading");
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [params] = useSearchParams();
  const active = usePageLifetime();
  useEffect(() => {
    let current = true;
    async function readAccounts() {
      try {
        const result = await authClient.listAccounts();
        if (!current) return;
        if (!result.data) throw new Error("Could not read linked accounts.");
        if (result.data.some((account) => account.userId !== userId))
          throw new Error("The account changed.");
        setStatus(
          result.data.some(
            (account) => account.providerId === creationDesktop.provider,
          )
            ? "linked"
            : "unlinked",
        );
      } catch {
        if (current) setStatus("unavailable");
      }
    }
    void readAccounts();
    return () => {
      current = false;
    };
  }, [userId, reload]);
  async function linkGoogle() {
    setPending(true);
    setMessage("");
    try {
      const result = await authClient.linkSocial({
        provider: creationDesktop.provider,
        callbackURL: "/",
        errorCallbackURL: "/?googleLink=failed",
      });
      if (!result.data?.url || result.error)
        throw new Error("Google linking failed.");
    } catch {
      if (active.current) {
        setMessage(copy.googleLinkFailed);
        setPending(false);
      }
    }
  }
  if (status === "unavailable")
    return (
      <>
        <Feedback message={copy.loadingFailed} />
        <Button
          variant="soft"
          onClick={() => {
            setStatus("loading");
            setReload((previous) => previous + 1);
          }}
        >
          {copy.retryAccountLinks}
        </Button>
      </>
    );
  if (status === "linked")
    return <Text role="status">{copy.googleLinked}</Text>;
  return (
    <>
      <Button
        variant="soft"
        size="3"
        disabled={status === "loading" || pending}
        onClick={() => void linkGoogle()}
      >
        <Pending busy={pending}>{copy.googleLink}</Pending>
      </Button>
      <Feedback
        message={
          message ||
          (params.get("googleLink") === "failed" ? copy.googleLinkFailed : "")
        }
      />
    </>
  );
}

export function AccountPage() {
  const { copy } = useCopy();
  const { data: session, isPending, error } = authClient.useSession();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = usePageLifetime();
  if (isPending) return <Text role="status">{copy.working}</Text>;
  if (error) return <Feedback message={copy.loadingFailed} />;
  if (!session) return <Navigate to="/sign-in" replace />;
  return (
    <>
      <Heading as="h1" size="7">
        {copy.accountTitle}
      </Heading>
      <Text as="p" size="2" color="gray" className="description">
        {copy.accountDescription}
      </Text>
      <Text as="p" weight="medium">
        {session.user.name}
      </Text>
      <Text as="p" color="gray" className="account-email">
        {session.user.email}
      </Text>
      <div className="account-actions">
        <GoogleAccountLink key={session.user.id} userId={session.user.id} />
        <Button asChild size="3" variant="soft">
          <Link to={passwordPath}>
            <KeyRound size={16} />
            {copy.title}
          </Link>
        </Button>
        {import.meta.env.VITE_SKILLS_URL && (
          <Button asChild size="3" variant="outline">
            <a href={import.meta.env.VITE_SKILLS_URL}>
              {copy.skills}
              <ArrowUpRight size={16} />
            </a>
          </Button>
        )}
        <Button
          size="3"
          variant="ghost"
          color="gray"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setMessage("");
            try {
              const result = await authClient.signOut();
              if (!active.current) return;
              if (result.error) setMessage(copy.requestFailed);
              else {
                location.assign("/sign-in");
                return;
              }
            } catch {
              if (active.current) setMessage(copy.requestFailed);
            }
            if (active.current) setBusy(false);
          }}
        >
          <Pending busy={busy}>
            <LogOut size={16} />
            {copy.signOut}
          </Pending>
        </Button>
      </div>
      <Feedback message={message} />
    </>
  );
}
export function ConsentPage() {
  const { copy } = useCopy();
  const [params] = useSearchParams();
  const { data: session, isPending, error } = authClient.useSession();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = usePageLifetime();
  if (isPending) return <Text role="status">{copy.working}</Text>;
  if (error) return <Feedback message={copy.loadingFailed} />;
  if (!session) {
    const query = new URLSearchParams(params);
    query.set("next", `/consent?${params}`);
    return <Navigate to={`/sign-in?${query}`} replace />;
  }
  async function consent(accept: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await authClient.oauth2.consent({
        accept,
        scope: params.get("scope") ?? "",
      });
      if (!active.current) return;
      if (result.error) setMessage(copy.requestRejected);
      else if (result.data?.url) {
        if (!result.data.redirect) location.assign(result.data.url);
        return;
      } else setMessage(copy.requestFailed);
    } catch {
      if (active.current) setMessage(copy.requestFailed);
    }
    if (active.current) setBusy(false);
  }
  return (
    <>
      <Heading as="h1" size="7">
        {copy.consentTitle}
      </Heading>
      <Text as="p" size="2" color="gray" className="description">
        {copy.consentDescription}
      </Text>
      <dl className="consent-details">
        <dt>{copy.account}</dt>
        <dd>{session.user.email}</dd>
        <dt>{copy.application}</dt>
        <dd>{params.get("client_id")}</dd>
        <dt>{copy.permissions}</dt>
        <dd>{params.get("scope")}</dd>
      </dl>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void consent(true);
        }}
      >
        <Button className="primary" type="submit" size="3" disabled={busy}>
          <Pending busy={busy}>{copy.allow}</Pending>
        </Button>
        <Button
          type="button"
          variant="soft"
          color="gray"
          size="3"
          disabled={busy}
          onClick={() => void consent(false)}
        >
          {copy.deny}
        </Button>
        <Feedback message={message} />
      </form>
    </>
  );
}
export function MissingPage() {
  const { copy } = useCopy();
  return (
    <>
      <Heading as="h1">{copy.notFound}</Heading>
      <TextLink asChild>
        <Link to="/">{copy.home}</Link>
      </TextLink>
    </>
  );
}
