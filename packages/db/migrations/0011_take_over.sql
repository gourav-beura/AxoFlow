-- Taking over a filling form (docs/adr/0065-take-over.md). Two new columns, null for every job already stored: no
-- existing value changes and no stage is added.

-- Where the form you took over stands. Null for a job that was never taken over.
ALTER TABLE job_work ADD COLUMN take_over TEXT CHECK (take_over IN ('open', 'asked', 'submitted', 'not_submitted'));
-- When you first took it over, in epoch milliseconds. It is set once and kept: a job that was taken over is never
-- submitted by the agent.
ALTER TABLE job_work ADD COLUMN taken_over_at_ms BIGINT;
ALTER TABLE job_work ADD CONSTRAINT job_work_taken_over CHECK ((take_over IS NULL) = (taken_over_at_ms IS NULL));
