-- The jobs and the history of each job's stage. The stage state is the one axoflow_pipeline's stage rules hold, and
-- only the adapter writes it (in one transaction with its history row). The checks here refuse the rows the rules
-- cannot produce, so a direct write cannot make one.

CREATE TABLE jobs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    platform TEXT NOT NULL CHECK (char_length(platform) BETWEEN 1 AND 200),
    source TEXT NOT NULL CHECK (char_length(source) BETWEEN 1 AND 200),
    requisition_id TEXT CHECK (char_length(requisition_id) BETWEEN 1 AND 200),
    company TEXT CHECK (char_length(company) BETWEEN 1 AND 200),
    title TEXT,
    url TEXT NOT NULL CHECK (url ~* '^https?://' AND octet_length(url) <= 2048),
    url_key TEXT NOT NULL UNIQUE CHECK (octet_length(url_key) <= 2048),
    location TEXT,
    description TEXT,
    posted_at_ms BIGINT,
    salary_min DOUBLE PRECISION,
    salary_max DOUBLE PRECISION,
    salary_currency TEXT,
    reason TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN (
        'found', 'shortlisted', 'drafted', 'awaiting_approval', 'ready', 'submitting', 'waiting_code',
        'filled', 'with_you', 'submitted', 'confirmed', 'needs_you', 'saved', 'skipped', 'failed'
    )),
    guided BOOLEAN NOT NULL,
    sent_by_you BOOLEAN NOT NULL,
    left_for_needs_you TEXT CHECK (left_for_needs_you IN (
        'found', 'shortlisted', 'drafted', 'awaiting_approval', 'ready', 'submitting', 'waiting_code', 'with_you'
    )),
    left_for_saved TEXT CHECK (left_for_saved IN (
        'found', 'shortlisted', 'drafted', 'awaiting_approval', 'ready', 'filled', 'with_you', 'needs_you'
    )),
    left_for_skipped TEXT CHECK (left_for_skipped IN (
        'found', 'shortlisted', 'drafted', 'awaiting_approval', 'ready', 'filled', 'with_you', 'needs_you', 'saved'
    )),
    maybe_submitted BOOLEAN NOT NULL,
    review_rounds INTEGER NOT NULL CHECK (review_rounds BETWEEN 0 AND 2),
    stopped_by TEXT CHECK (stopped_by IN (
        'company', 'title', 'location', 'age', 'sponsorship', 'experience', 'prescore', 'scout'
    )),
    overruled TEXT[] NOT NULL DEFAULT '{}' CHECK (overruled <@ ARRAY[
        'company', 'title', 'location', 'age', 'sponsorship', 'experience', 'prescore', 'scout'
    ]::TEXT[]),
    approved BOOLEAN NOT NULL,
    entered_at_ms BIGINT NOT NULL,
    found_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- Each stage left is present exactly when it applies: for the stage itself, or for the stage a skipped, failed
    -- or saved job will return to.
    CHECK ((left_for_skipped IS NOT NULL) = (stage IN ('skipped', 'failed'))),
    CHECK ((left_for_saved IS NOT NULL) = (stage = 'saved' OR left_for_skipped IS NOT DISTINCT FROM 'saved')),
    CHECK ((left_for_needs_you IS NOT NULL) = (
        stage = 'needs_you'
        OR left_for_saved IS NOT DISTINCT FROM 'needs_you'
        OR left_for_skipped IS NOT DISTINCT FROM 'needs_you'
    )),
    -- A job that may have been submitted is marked so, and only a job that may have been submitted is.
    CHECK (maybe_submitted OR stage NOT IN ('submitting', 'waiting_code', 'submitted', 'confirmed')),
    CHECK (NOT maybe_submitted OR stage IN (
        'submitting', 'waiting_code', 'submitted', 'confirmed', 'needs_you', 'skipped'
    )),
    -- A job that left a submit stage, for needs you (here or nested in saved or skipped), keeps the mark until you
    -- confirm it was not sent.
    CHECK (left_for_needs_you NOT IN ('submitting', 'waiting_code') OR maybe_submitted)
);

-- The posting key is one job. A company and requisition ID, with the platform, are one job too, ignoring case.
CREATE UNIQUE INDEX jobs_company_requisition_key
    ON jobs (platform, lower(company), requisition_id)
    WHERE company IS NOT NULL AND requisition_id IS NOT NULL;

CREATE TABLE job_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_id BIGINT NOT NULL REFERENCES jobs (id),
    at_ms BIGINT NOT NULL,
    from_stage TEXT CHECK (from_stage IN (
        'found', 'shortlisted', 'drafted', 'awaiting_approval', 'ready', 'submitting', 'waiting_code', 'filled',
        'with_you', 'submitted', 'confirmed', 'needs_you', 'saved', 'skipped', 'failed'
    )),
    to_stage TEXT NOT NULL CHECK (to_stage IN (
        'found', 'shortlisted', 'drafted', 'awaiting_approval', 'ready', 'submitting', 'waiting_code', 'filled',
        'with_you', 'submitted', 'confirmed', 'needs_you', 'saved', 'skipped', 'failed'
    )),
    action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 60),
    who TEXT NOT NULL CHECK (char_length(who) BETWEEN 1 AND 200),
    reason TEXT NOT NULL,
    -- The first row has no stage before it, and only the first row does.
    CHECK ((from_stage IS NULL) = (action = 'added'))
);

CREATE INDEX job_history_by_job ON job_history (job_id, id);
