ALTER TABLE feedback_attempts ADD COLUMN payload TEXT;
ALTER TABLE feedback_attempts ADD COLUMN dispatch_at INTEGER;
ALTER TABLE feedback_attempts ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0;

UPDATE feedback_attempts SET dispatch_at = attempted_at WHERE state = 'pending';

CREATE INDEX feedback_delivery_due ON feedback_attempts(next_attempt_at, attempted_at)
  WHERE state = 'pending';
