import { useEffect, useRef } from "react";
import type { ComponentProps } from "react";
import { Callout, Spinner, Text, TextField } from "@radix-ui/themes";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { useCopy } from "./copy";
import { passwordPolicy } from "../../contracts/passwords";

export function Field({
  label,
  ...props
}: ComponentProps<typeof TextField.Root> & { label: string }) {
  return (
    <label className="field">
      <Text as="span" size="2" weight="medium">
        {label}
      </Text>
      <TextField.Root size="3" required {...props} />
    </label>
  );
}
export function PasswordFields() {
  const { copy } = useCopy();
  function validate(form: HTMLFormElement | null) {
    if (!form) return;
    const password = form.elements.namedItem("newPassword") as HTMLInputElement;
    const confirmation = form.elements.namedItem(
      "confirmation",
    ) as HTMLInputElement;
    confirmation.setCustomValidity(
      confirmation.value && confirmation.value !== password.value
        ? copy.mismatch
        : "",
    );
  }
  return (
    <>
      <Field
        label={copy.next}
        name="newPassword"
        type="password"
        autoComplete="new-password"
        minLength={passwordPolicy.minLength}
        maxLength={passwordPolicy.maxLength}
        aria-describedby="password-guidance"
        onInput={(event) => validate(event.currentTarget.form)}
      />
      <Text id="password-guidance" size="1" color="gray">
        {copy.bounds
          .replace("{min}", String(passwordPolicy.minLength))
          .replace("{max}", String(passwordPolicy.maxLength))}
      </Text>
      <Field
        label={copy.confirm}
        name="confirmation"
        type="password"
        autoComplete="new-password"
        minLength={passwordPolicy.minLength}
        maxLength={passwordPolicy.maxLength}
        onInput={(event) => validate(event.currentTarget.form)}
      />
    </>
  );
}
export function Feedback({
  message,
  success = false,
}: {
  message: string;
  success?: boolean;
}) {
  return (
    <div id="password-message" role="status" aria-live="polite">
      {message && (
        <Callout.Root color={success ? "green" : "amber"} size="1">
          <Callout.Icon>
            {success ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          </Callout.Icon>
          <Callout.Text>{message}</Callout.Text>
        </Callout.Root>
      )}
    </div>
  );
}
export function Pending({
  busy,
  children,
}: {
  busy: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
      {busy && <Spinner />}
      {children}
    </>
  );
}
// Each mounted page owns its pending result; leaving it discards presentation updates.
export function usePageLifetime() {
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return active;
}
