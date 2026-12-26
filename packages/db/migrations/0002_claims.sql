-- Leases and limits (docs/adr/0036-job-leases.md). Work state has one row per job: the paused flag, the last claim
-- number, who holds the claim, when the lease ends, and how many leases have run out. Settings have exactly one row.
-- Only the adapter writes these. The stage is still written by UPDATE_STAGE alone.

CREATE TABLE job_work (
    job_id BIGINT PRIMARY KEY REFERENCES jobs (id),
    paused BOOLEAN NOT NULL DEFAULT false,
    -- The last claim number handed out. Numbers are never reused, so a stale holder's number never matches again.
    claim_number BIGINT NOT NULL DEFAULT 0 CHECK (claim_number >= 0),
    claimed_by TEXT CHECK (char_length(claimed_by) BETWEEN 1 AND 200),
    -- Set exactly while a claim is held. The lease is compared with the database clock.
    lease_until TIMESTAMPTZ,
    -- Leases that ran out over the job's life. Your accepted action sets it back to 0.
    expiries INTEGER NOT NULL DEFAULT 0 CHECK (expiries >= 0),
    CHECK ((claimed_by IS NULL) = (lease_until IS NULL))
);

-- Every job gets its work row in the same statement that adds the job, so no path can add a job without one.
CREATE FUNCTION create_job_work() RETURNS trigger AS $$
BEGIN
    INSERT INTO job_work (job_id) VALUES (NEW.id);
    RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE TRIGGER jobs_create_work AFTER INSERT ON jobs
    FOR EACH ROW EXECUTE FUNCTION create_job_work();

-- Jobs that were stored before this migration get their row now.
INSERT INTO job_work (job_id) SELECT id FROM jobs;

CREATE TABLE settings (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    pause_all BOOLEAN NOT NULL DEFAULT false,
    daily_cap INTEGER NOT NULL DEFAULT 60 CHECK (daily_cap >= 0),
    time_zone TEXT NOT NULL DEFAULT 'America/Chicago' CHECK (char_length(time_zone) BETWEEN 1 AND 64),
    lease_seconds INTEGER NOT NULL DEFAULT 600 CHECK (lease_seconds BETWEEN 1 AND 86400),
    -- A renewal at least twice in each lease, so one missed renewal does not lose the claim.
    renew_seconds INTEGER NOT NULL DEFAULT 60 CHECK (renew_seconds >= 1 AND renew_seconds * 2 <= lease_seconds)
);

INSERT INTO settings (id) VALUES (1);

-- The daily cap counts these rows for the day in the set time zone.
CREATE INDEX job_history_starts ON job_history (at_ms) WHERE action = 'start_submitting';
