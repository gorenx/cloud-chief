-- Password recovery generation used to reject overlapping OAuth token issuance.
CREATE TABLE oauth_revocations (
  user_id text PRIMARY KEY NOT NULL,
  generation integer NOT NULL,
  revoked_at integer NOT NULL
);
