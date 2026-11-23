CREATE TABLE feedback_attempts (
  submission_id TEXT PRIMARY KEY,
  key_digest TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'created', 'rejected')),
  issue_number INTEGER
);

CREATE INDEX feedback_attempts_by_time ON feedback_attempts(attempted_at);
