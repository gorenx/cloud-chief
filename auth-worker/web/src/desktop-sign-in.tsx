import { useEffect, useState } from "react";
import { Button, Text } from "@radix-ui/themes";
import { createAuthClient } from "better-auth/client";
import { electronProxyClient } from "@better-auth/electron/proxy";
import { creationDesktop } from "../../contracts/creation-desktop";
import { useCopy } from "./copy";

const client = createAuthClient({
  plugins: [
    electronProxyClient({
      protocol: creationDesktop.protocol,
      clientID: creationDesktop.clientID,
    }),
  ],
  fetchOptions: { retry: 0 },
});
const opaqueParameter = /^[A-Za-z0-9_-]{43}$/;

export function DesktopSignIn({ complete = false }: { complete?: boolean }) {
  const { copy } = useCopy();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [handoff] = useState(() =>
    complete ? client.electron.getAuthorizationCode() : null,
  );
  useEffect(() => {
    if (!handoff) return;
    const interval = client.ensureElectronRedirect();
    return () => clearInterval(interval);
  }, [handoff]);
  const params = new URLSearchParams(window.location.search);
  const state = params.get("state") ?? "";
  const challenge = params.get("code_challenge") ?? "";
  if (failed) return <Text role="alert">{copy.desktopDeclined}</Text>;
  if (
    !complete &&
    (!opaqueParameter.test(state) || !opaqueParameter.test(challenge))
  )
    return <Text role="alert">{copy.desktopExpired}</Text>;
  if (complete) {
    if (!handoff || !/^[A-Za-z0-9_%=-]{1,1024}$/.test(handoff))
      return <Text role="alert">{copy.desktopExpired}</Text>;
    return (
      <>
        <Text as="p">{copy.desktopComplete}</Text>
        <Button asChild>
          <a
            href={
              creationDesktop.protocol + "://auth/callback#token=" + handoff
            }
          >
            {copy.desktopOpen}
          </a>
        </Button>
      </>
    );
  }
  async function signIn() {
    setPending(true);
    try {
      const result = await client.signIn.social({
        provider: creationDesktop.provider,
        callbackURL: creationDesktop.completePath,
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
      if (result.error) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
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
