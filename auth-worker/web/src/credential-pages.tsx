import { useState } from "react";
import { Button, Heading, Link as TextLink, Text } from "@radix-ui/themes";
import { Link, useSearchParams } from "react-router-dom";
import { authClient } from "./auth-client";
import { useCopy } from "./copy";
import { Field, Feedback, Pending, usePageLifetime } from "./controls";
import { passwordPolicy, recoveryPaths } from "../../contracts/passwords";

export function callbackPath(value: string | null): string {
  if (!value?.startsWith("/") || /[\\\x00-\x20]/.test(value)) return "/";
  const target = new URL(value, location.origin);
  return target.origin === location.origin
    ? `${target.pathname}${target.search}${target.hash}`
    : "/";
}
export function CredentialPage({ signup = false }: { signup?: boolean }) {
  const { copy } = useCopy();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = usePageLifetime();
  const next = callbackPath(params.get("next"));
  const completed = !signup ? params.get("reason") : null;
  const completion =
    completed === "password-changed"
      ? copy.success
      : completed === "password-reset"
        ? copy.resetSuccess
        : "";
  const linkedQuery = new URLSearchParams(params);
  linkedQuery.set("next", next);
  return (
    <>
      <Heading size="7" as="h1">
        {signup ? copy.create : copy.welcome}
      </Heading>
      <Text as="p" color="gray" size="2" className="description">
        {signup ? copy.signupDescription : copy.loginDescription}
      </Text>
      <Feedback message={completion} success />
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const values = new FormData(event.currentTarget);
          const credentials = {
            email: String(values.get("email")),
            password: String(values.get("password")),
            callbackURL: next,
          };
          setBusy(true);
          setMessage("");
          try {
            const result = signup
              ? await authClient.signUp.email({
                  ...credentials,
                  name: String(values.get("name")),
                })
              : await authClient.signIn.email(credentials);
            if (!active.current) return;
            if (result.error) {
              setMessage(
                result.error.status === 429
                  ? copy.rateLimited
                  : signup
                    ? copy.signupFailed
                    : copy.loginFailed,
              );
            } else if (result.data) {
              if ("redirect" in result.data && result.data.redirect) return;
              location.assign(
                "url" in result.data && typeof result.data.url === "string"
                  ? result.data.url
                  : next,
              );
              return;
            } else setMessage(copy.requestFailed);
          } catch {
            if (active.current) setMessage(copy.requestFailed);
          }
          if (active.current) setBusy(false);
        }}
      >
        <fieldset disabled={busy}>
          {signup && (
            <Field label={copy.name} name="name" autoComplete="name" />
          )}
          <Field
            label={copy.email}
            name="email"
            type="email"
            autoComplete="email"
          />
          <Field
            label={copy.password}
            name="password"
            type="password"
            autoComplete={signup ? "new-password" : "current-password"}
            minLength={passwordPolicy.minLength}
            maxLength={passwordPolicy.maxLength}
          />
          {!signup && (
            <TextLink asChild size="2" className="forgot-link">
              <Link to={recoveryPaths.request}>{copy.forgot}</Link>
            </TextLink>
          )}
          <Button type="submit" size="3" className="primary">
            <Pending busy={busy}>
              {signup
                ? busy
                  ? copy.creating
                  : copy.create
                : busy
                  ? copy.loggingIn
                  : copy.login}
            </Pending>
          </Button>
        </fieldset>
        <Feedback message={message} />
      </form>
      <Text as="p" size="2" color="gray" className="form-footer">
        {signup ? copy.haveAccount : copy.noAccount}{" "}
        <TextLink asChild>
          <Link to={`${signup ? "/sign-in" : "/sign-up"}?${linkedQuery}`}>
            {signup ? copy.login : copy.create}
          </Link>
        </TextLink>
      </Text>
    </>
  );
}
