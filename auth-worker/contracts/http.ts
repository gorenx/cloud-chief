export const authInputPolicy = {
  bodyBytes: 64 * 1024,
  collectionEntries: 32,
  collectionFields: [
    "redirect_uris",
    "post_logout_redirect_uris",
    "contacts",
    "grant_types",
    "response_types",
    "resource",
  ],
} as const;
