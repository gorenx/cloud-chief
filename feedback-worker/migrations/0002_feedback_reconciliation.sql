ALTER TABLE feedback_attempts
  ADD COLUMN reconciliation_page INTEGER NOT NULL DEFAULT 1
  CHECK (reconciliation_page >= 1);
