/** First-party resource and desktop redirect identifiers shared by Auth and its web UI. */
export const creationDesktop = {
  proofLifetimeSeconds: 5 * 60,
  audience: "https://angoren.com/resources/creation-desktop-api",
  tokenPath: "/api/tokens/creation-desktop",
  clientID: "creation-desktop",
  protocol: "com.angoren.creation",
  startPath: "/creation-desktop/google",
  errorPath: "/creation-desktop/error",
  completePath: "/creation-desktop/complete",
  provider: "google",
} as const;
