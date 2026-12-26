-- Match scores and the daily spending limit (docs/adr/0058-match-scores.md). Three new tables; no existing table changes.

-- What one calendar day, in the settings' time zone, has committed to scoring, in billionths of a US dollar. The check
-- is the limit of 1 US dollar, whatever writes the row. `is_full` says the last try to reserve did not fit.
CREATE TABLE score_days (
    day DATE PRIMARY KEY,
    committed_nano BIGINT NOT NULL CHECK (committed_nano BETWEEN 0 AND 1000000000),
    is_full BOOLEAN NOT NULL DEFAULT FALSE
);

-- One batch of requests. `reserved_nano` is added to its day before the API is called. `api_id` is NULL until the API
-- answered the create call.
CREATE TABLE score_batches (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    day DATE NOT NULL REFERENCES score_days (day),
    api_id TEXT CHECK (char_length(api_id) BETWEEN 1 AND 200),
    state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'ended', 'refused', 'lost')),
    request_count INTEGER NOT NULL CHECK (request_count > 0),
    reserved_nano BIGINT NOT NULL CHECK (reserved_nano >= 0),
    spent_nano BIGINT CHECK (spent_nano >= 0),
    created_at_ms BIGINT NOT NULL,
    sent_at_ms BIGINT,
    ended_at_ms BIGINT,
    CHECK (state <> 'sent' OR (api_id IS NOT NULL AND sent_at_ms IS NOT NULL))
);

-- One batch is open at a time, however many servers run.
CREATE UNIQUE INDEX score_batches_one_open ON score_batches ((true)) WHERE state IN ('sending', 'sent');

-- One job in one batch. A job's score is its latest `scored` row. The marks are digests of what was sent, so no text of
-- a profile or a posting is stored here, apart from the phrases that were kept.
CREATE TABLE score_requests (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id BIGINT NOT NULL REFERENCES score_batches (id),
    job_id BIGINT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    candidate_mark TEXT NOT NULL,
    posting_mark TEXT NOT NULL,
    instruction_version INTEGER NOT NULL,
    reserved_nano BIGINT NOT NULL CHECK (reserved_nano >= 0),
    spent_nano BIGINT CHECK (spent_nano >= 0),
    outcome TEXT CHECK (outcome IN ('scored', 'failed', 'not_run')),
    score_tenths SMALLINT CHECK (score_tenths BETWEEN 10 AND 50),
    fits TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(fits) <= 3),
    gaps TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(gaps) <= 2),
    concern TEXT CHECK (concern IN ('none', 'role', 'seniority', 'location', 'work_authorization', 'pay')),
    -- The person asked for this job to be scored again.
    refresh BOOLEAN NOT NULL DEFAULT FALSE,
    created_at_ms BIGINT NOT NULL,
    finished_at_ms BIGINT,
    UNIQUE (batch_id, job_id),
    CHECK ((outcome IS NOT DISTINCT FROM 'scored') = (score_tenths IS NOT NULL)),
    CHECK ((score_tenths IS NULL) = (concern IS NULL))
);

CREATE INDEX score_requests_job ON score_requests (job_id, id DESC);
