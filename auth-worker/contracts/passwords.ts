export const passwordPolicy = { minLength: 8, maxLength: 128 } as const;
export const passwordPath = "/change-password";
export const recoveryPaths = {
  request: "/forgot-password",
  reset: "/reset-password",
} as const;
export const recoveryPolicy = {
  tokenSeconds: 30 * 60,
  deliveryMilliseconds: 10000,
} as const;
