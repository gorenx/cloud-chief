import { createAuthClient } from "better-auth/react";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

import { electronProxyClient } from "@better-auth/electron/proxy";
import { creationDesktop } from "../../contracts/creation-desktop";

export const authClient = createAuthClient({
  plugins: [
    oauthProviderClient(),
    electronProxyClient({
      protocol: creationDesktop.protocol,
      clientID: creationDesktop.clientID,
    }),
  ],
  fetchOptions: { retry: 0 },
});
