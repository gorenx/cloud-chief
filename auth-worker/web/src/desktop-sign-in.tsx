import { useEffect, useState } from "react";
import { Button, Text } from "@radix-ui/themes";
import { authClient } from "./auth-client";
import { creationDesktop } from "../../contracts/creation-desktop";
import { useCopy } from "./copy";

const handoffCookie = "better-auth." + creationDesktop.clientID;
const opaqueParameter = /^[A-Za-z0-9_-]{43}$/;

function handoffAddress(expectedState: string) {
  const encoded = authClient.electron.getAuthorizationCode();
  if (!encoded || !opaqueParameter.test(expectedState) || encoded.length > 1024)
    return null;
  try {
    const payload = decodeURIComponent(encoded);
    if (!/^[A-Za-z0-9_-]+={0,2}$/.test(payload)) return null;
    const { state, identifier } = JSON.parse(
      atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (
      state !== expectedState ||
      typeof identifier !== "string" ||
      !/^[A-Za-z0-9]{32}$/.test(identifier)
    )
      return null;
    return creationDesktop.protocol + "://auth/callback#token=" + encoded;
  } catch {
    return null;
  }
}

export function DesktopSignIn({ complete = false }: { complete?: boolean }) {
  const { copy } = useCopy();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const params = new URLSearchParams(window.location.search);
  const state = params.get("state") ?? "";
  const [handoff] = useState(() => (complete ? handoffAddress(state) : null));
  useEffect(() => {
    if (!handoff) return;
    const current = authClient.electron.getAuthorizationCode();
    if (!current || !handoff.endsWith("#token=" + current)) return;
    document.cookie = handoffCookie + "=; Max-Age=0; Path=/";
    window.location.replace(handoff);
  }, [handoff]);
  const challenge = params.get("code_challenge") ?? "";
  if (failed) return <Text role="alert">{copy.desktopDeclined}</Text>;
  if (
    !complete &&
    (!opaqueParameter.test(state) || !opaqueParameter.test(challenge))
  )
    return <Text role="alert">{copy.desktopExpired}</Text>;
  if (complete) {
    if (!handoff) return <Text role="alert">{copy.desktopExpired}</Text>;
    return (
      <>
        <Text as="p">{copy.desktopComplete}</Text>
        <Button asChild>
          <a href={handoff}>{copy.desktopOpen}</a>
        </Button>
      </>
    );
  }
  async function signIn() {
    setPending(true);
    try {
      const result = await authClient.signIn.social({
        provider: creationDesktop.provider,
        callbackURL:
          creationDesktop.completePath + "?" + new URLSearchParams({ state }),
        errorCallbackURL: creationDesktop.errorPath,
        fetchOptions: {
          query: {
            client_id: creationDesktop.clientID,
            state,
            code_challenge: challenge,
            code_challenge_method: "S256",
          },
        },
      });
      if (result.error || !result.data?.url)
        throw new Error("Google sign-in did not start.");
    } catch {
      setFailed(true);
      setPending(false);
    }
  }
  return (
    <>
      <Text as="p">{copy.desktopFirstSignIn}</Text>
      <Button disabled={pending} onClick={() => void signIn()}>
        {copy.desktopGoogle}
      </Button>
    </>
  );
}
