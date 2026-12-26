-- Cover letters and the daily writing limit (docs/adr/0061-writer-and-reviewer.md). Two new columns, false and null for
-- every job already stored, and three new tables. No existing value changes.

-- True while you asked for this pulled job's letter: the Writer and Reviewer may take it although it is held.
ALTER TABLE job_work ADD COLUMN released_for_writing BOOLEAN NOT NULL DEFAULT false;
-- When it was released, in epoch milliseconds: letters are written in that order.
ALTER TABLE job_work ADD COLUMN released_for_writing_at_ms BIGINT;

-- One version of a job's letter.
CREATE TABLE letters (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_id BIGINT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version > 0),
    -- The sentences with their evidence. An empty list holds only what you asked before any letter was written.
    sentences JSONB NOT NULL,
    greeting TEXT NOT NULL,
    signoff_name TEXT,
    -- What the checks in code found, and what the Reviewer found.
    code_findings TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(code_findings) <= 10),
    review_findings TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(review_findings) <= 10),
    result TEXT CHECK (result IN ('passed', 'findings')),
    -- You sent this letter back, with this comment or none.
    asked_again BOOLEAN NOT NULL DEFAULT false,
    comment TEXT CHECK (char_length(comment) <= 1000),
    -- Digests of the profile and posting that were sent, so a change since then shows.
    profile_mark TEXT NOT NULL,
    posting_mark TEXT NOT NULL,
    writer_version INTEGER NOT NULL,
    writer_model TEXT NOT NULL,
    reviewer_version INTEGER,
    reviewer_model TEXT,
    written_at_ms BIGINT NOT NULL,
    reviewed_at_ms BIGINT,
    approved_at_ms BIGINT,
    UNIQUE (job_id, version)
);

-- What one calendar day, in the settings' time zone, has committed to writing and reviewing, in billionths of a US
-- dollar. The check is the limit of 3 US dollars, whatever writes the row. `is_full` says the last try did not fit.
CREATE TABLE writing_days (
    day DATE PRIMARY KEY,
    committed_nano BIGINT NOT NULL CHECK (committed_nano BETWEEN 0 AND 3000000000),
    is_full BOOLEAN NOT NULL DEFAULT false
);

-- One call to the Claude API. It holds no text. `outcome` is null while the call runs, or if the server stopped in it.
CREATE TABLE writing_calls (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_id BIGINT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    day DATE NOT NULL REFERENCES writing_days (day),
    round INTEGER NOT NULL CHECK (round >= 0),
    station TEXT NOT NULL CHECK (station IN ('writer', 'reviewer')),
    reserved_nano BIGINT NOT NULL CHECK (reserved_nano >= 0),
    spent_nano BIGINT CHECK (spent_nano >= 0),
    outcome TEXT CHECK (outcome IN ('ok', 'declined', 'unusable', 'refused', 'unclear')),
    created_at_ms BIGINT NOT NULL,
    finished_at_ms BIGINT
);

CREATE INDEX writing_calls_job ON writing_calls (job_id, id);
