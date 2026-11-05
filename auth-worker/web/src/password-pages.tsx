import { useEffect, useState } from "react";
import { Button, Heading, Link as TextLink, Text } from "@radix-ui/themes";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { authClient } from "./auth-client";
import { useCopy } from "./copy";
import {
  Field,
  Feedback,
  PasswordFields,
  Pending,
  usePageLifetime,
} from "./controls";
import { passwordPath, recoveryPaths } from "../../contracts/passwords";

export function RecoveryPage() {
  const { copy } = useCopy();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState("");
  const active = usePageLifetime();
  return (
    <>
      <Heading as="h1" size="7">
        {copy.recoveryTitle}
      </Heading>
      <Text as="p" color="gray" size="2" className="description">
        {copy.recoveryDescription}
      </Text>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || sent) return;
          const email = String(new FormData(event.currentTarget).get("email"));
          setBusy(true);
          setMessage("");
          try {
            const result = await authClient.requestPasswordReset({
              email,
              redirectTo: new URL(recoveryPaths.reset, location.origin).href,
            });
            if (!active.current) return;
            if (result.error)
              setMessage(
                result.error.status === 429
                  ? copy.rateLimited
                  : copy.requestFailed,
              );
            else if (result.data?.status) {
              setSent(true);
              setMessage(copy.requested);
            } else setMessage(copy.requestFailed);
          } catch {
            if (active.current) setMessage(copy.requestFailed);
          }
          if (active.current) setBusy(false);
        }}
      >
        <fieldset disabled={busy || sent}>
          <Field
            label={copy.email}
            name="email"
            type="email"
            autoComplete="email"
          />
          <Button className="primary" type="submit" size="3">
            <Pending busy={busy}>{busy ? copy.sending : copy.sendLink}</Pending>
          </Button>
        </fieldset>
        <Feedback message={message} success={sent} />
      </form>
      <BackToLogin />
    </>
  );
}
export function ResetPage() {
  const navigate = useNavigate();
  const { copy } = useCopy();
  const [token] = useState(
    () => new URLSearchParams(location.search).get("token") ?? "",
  );
  const [busy, setBusy] = useState(false);

  const [unknown, setUnknown] = useState(false);
  const [invalid, setInvalid] = useState(!token);
  const [message, setMessage] = useState("");
  const active = usePageLifetime();
  useEffect(() => {
    history.replaceState(history.state, "", recoveryPaths.reset);
  }, []);
  return (
    <>
      <Heading as="h1" size="7">
        {copy.recoveryTitle}
      </Heading>
      <Text as="p" size="2" color="gray" className="description">
        {copy.resetDescription}
      </Text>
      {invalid ? (
        <>
          <Feedback message={copy.invalidLink} />
          <TextLink asChild>
            <Link to={recoveryPaths.request}>{copy.requestAgain}</Link>
          </TextLink>
        </>
      ) : (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || unknown) return;
            const form = event.currentTarget;
            const newPassword = String(new FormData(form).get("newPassword"));
            setBusy(true);
            setMessage("");
            try {
              const result = await authClient.resetPassword({
                newPassword,
                token,
              });
              if (!active.current) return;
              if (result.error) {
                if (
                  ["INVALID_TOKEN", "TOKEN_EXPIRED"].includes(
                    result.error.code ?? "",
                  )
                )
                  setInvalid(true);
                else if ([400, 401, 403, 429].includes(result.error.status))
                  setMessage(
                    result.error.status === 429
                      ? copy.rateLimited
                      : copy.requestRejected,
                  );
                else {
                  setUnknown(true);
                  setMessage(copy.unknown);
                }
              } else if (result.data?.status) {
                form.reset();
                navigate("/sign-in?reason=password-reset", { replace: true });
              } else {
                setUnknown(true);
                setMessage(copy.unknown);
              }
            } catch {
              if (active.current) {
                setUnknown(true);
                setMessage(copy.unknown);
              }
            }
            if (active.current) setBusy(false);
          }}
        >
          <fieldset disabled={busy || unknown}>
            <PasswordFields />
            <Button className="primary" type="submit" size="3">
              <Pending busy={busy}>
                {busy ? copy.resetPending : copy.resetSubmit}
              </Pending>
            </Button>
          </fieldset>
          <Feedback message={message} />
        </form>
      )}
      <BackToLogin />
    </>
  );
}
export function ChangePasswordPage() {
  const navigate = useNavigate();
  const { copy } = useCopy();
  const { data: session, isPending, error } = authClient.useSession();
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [message, setMessage] = useState("");
  const active = usePageLifetime();
  const [account, setAccount] = useState<{ id: string; email: string } | null>(
    null,
  );
  if (isPending) return <Text role="status">{copy.working}</Text>;
  if (error) return <Feedback message={copy.loadingFailed} />;
  if (!session && !busy && !unknown)
    return (
      <Navigate
        to={`/sign-in?${new URLSearchParams({ next: passwordPath })}`}
        replace
      />
    );
  const user = session?.user ?? account;
  if (!user) return <Text role="status">{copy.working}</Text>;
  return (
    <>
      <Heading as="h1" size="7">
        {copy.title}
      </Heading>
      <Text as="p" size="2" color="gray" className="description">
        {copy.description}
      </Text>
      <Text as="p" size="2" className="account-email">
        {user.email}
      </Text>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || unknown) return;
          const form = event.currentTarget;
          const values = new FormData(form);
          const submission = {
            currentPassword: String(values.get("currentPassword")),
            newPassword: String(values.get("newPassword")),
            revokeOtherSessions: false,
          };
          setAccount(user);
          setBusy(true);
          setMessage("");
          try {
            const current = await authClient.getSession({
              query: { disableCookieCache: true },
            });
            if (!active.current) return;
            if (current.error || current.data?.user.id !== user.id) {
              setMessage(
                current.error && current.error.status !== 401
                  ? copy.loadingFailed
                  : copy.expired,
              );
              setBusy(false);
              return;
            }
            const result = await authClient.changePassword(submission);
            if (!active.current) return;
            if (result.error) {
              if ([401, 409].includes(result.error.status))
                setMessage(copy.expired);
              else if ([400, 403, 429].includes(result.error.status))
                setMessage(
                  result.error.code === "INVALID_PASSWORD"
                    ? copy.invalid
                    : result.error.status === 429
                      ? copy.rateLimited
                      : copy.rejected,
                );
              else {
                setUnknown(true);
                setMessage(copy.unknown);
              }
            } else if (result.data?.user.id === user.id) {
              form.reset();
              navigate("/sign-in?reason=password-changed", { replace: true });
            } else {
              setUnknown(true);
              setMessage(copy.unknown);
            }
          } catch {
            if (active.current) {
              setUnknown(true);
              setMessage(copy.unknown);
            }
          }
          if (active.current) setBusy(false);
        }}
      >
        <fieldset disabled={busy || unknown}>
          <Field
            label={copy.current}
            name="currentPassword"
            type="password"
            autoComplete="current-password"
          />
          <PasswordFields />
          <Button className="primary" type="submit" size="3">
            <Pending busy={busy}>{busy ? copy.pending : copy.submit}</Pending>
          </Button>
        </fieldset>
        <Feedback message={message} />
      </form>
      {unknown && <BackToLogin />}
      <TextLink asChild size="2" className="back-link">
        <Link to="/">{copy.home}</Link>
      </TextLink>
    </>
  );
}
function BackToLogin() {
  const { copy } = useCopy();
  return (
    <TextLink asChild size="2" className="back-link">
      <Link to="/sign-in">{copy.back}</Link>
    </TextLink>
  );
}
