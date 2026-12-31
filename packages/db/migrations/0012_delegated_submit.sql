-- Per-account delegated submit mode (docs/adr/0078-delegated-submit-gate.md). Default off for every
-- existing and new account. No other column. The server master switch is environment, not schema.

ALTER TABLE accounts
  ADD COLUMN delegated_submit TEXT NOT NULL DEFAULT 'off'
  CHECK (delegated_submit IN ('off', 'dry_run', 'on'));
