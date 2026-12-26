-- Postings apart from jobs, an owner for each job, and what a pull keeps (docs/adr/0051-job-ingest.md). A job's posting
-- columns are copied into the new postings table, the copy is checked value by value, and only then are the old columns
-- dropped. sqlx runs this file in one transaction, so a failed check leaves the database as version 0006 had it.

CREATE TABLE postings (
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
    found_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- The board of the company list that last listed the posting, as `platform/board`. NULL until a pull sees it.
    board TEXT CHECK (char_length(board) BETWEEN 1 AND 500)
);

INSERT INTO postings (platform, source, requisition_id, company, title, url, url_key, location, description,
    posted_at_ms, salary_min, salary_max, salary_currency, found_at)
SELECT platform, source, requisition_id, company, title, url, url_key, location, description,
    posted_at_ms, salary_min, salary_max, salary_currency, found_at
FROM jobs ORDER BY id;

ALTER TABLE jobs ADD COLUMN posting_id BIGINT REFERENCES postings (id);
-- NULL until a first account exists, which claims every unowned job.
ALTER TABLE jobs ADD COLUMN account_id BIGINT REFERENCES accounts (id);

UPDATE jobs SET posting_id = p.id, account_id = (SELECT id FROM accounts WHERE is_first)
FROM postings p WHERE p.url_key = jobs.url_key;

DO $$
BEGIN
    IF (SELECT count(*) FROM postings) <> (SELECT count(*) FROM jobs) OR EXISTS (
        SELECT 1 FROM jobs j LEFT JOIN postings p ON p.id = j.posting_id
        WHERE p.id IS NULL
            OR ROW(j.platform, j.source, j.requisition_id, j.company, j.title, j.url, j.url_key, j.location,
                    j.description, j.posted_at_ms, j.salary_min, j.salary_max, j.salary_currency, j.found_at)
                IS DISTINCT FROM
                ROW(p.platform, p.source, p.requisition_id, p.company, p.title, p.url, p.url_key, p.location,
                    p.description, p.posted_at_ms, p.salary_min, p.salary_max, p.salary_currency, p.found_at)
    ) THEN
        RAISE EXCEPTION 'the copy of the postings does not match the jobs, so nothing was changed';
    END IF;
END
$$;

-- The index on company and requisition ID and the unique posting key go with their columns.
ALTER TABLE jobs DROP COLUMN platform, DROP COLUMN source, DROP COLUMN requisition_id, DROP COLUMN company,
    DROP COLUMN title, DROP COLUMN url, DROP COLUMN url_key, DROP COLUMN location, DROP COLUMN description,
    DROP COLUMN posted_at_ms, DROP COLUMN salary_min, DROP COLUMN salary_max, DROP COLUMN salary_currency;
ALTER TABLE jobs ALTER COLUMN posting_id SET NOT NULL;
-- One job for each posting and account. NULL counts as one owner, so a posting has one unowned job at most.
ALTER TABLE jobs ADD CONSTRAINT jobs_posting_account_key UNIQUE NULLS NOT DISTINCT (posting_id, account_id);
CREATE INDEX jobs_by_account ON jobs (account_id);

CREATE UNIQUE INDEX postings_company_requisition_key
    ON postings (platform, lower(company), requisition_id)
    WHERE company IS NOT NULL AND requisition_id IS NOT NULL;
CREATE INDEX postings_by_board ON postings (board);

-- A pulled job is held until a later job releases it, so no station works on it. `listed` says whether the last read of
-- its board still showed it as a match.
ALTER TABLE job_work ADD COLUMN held BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE job_work ADD COLUMN listed BOOLEAN NOT NULL DEFAULT true;

-- The last try of each board of the company list. `tried_at_ms` is when its read began.
CREATE TABLE feed_boards (
    platform TEXT NOT NULL CHECK (char_length(platform) BETWEEN 1 AND 200),
    board TEXT NOT NULL CHECK (char_length(board) BETWEEN 1 AND 500),
    tried_at_ms BIGINT NOT NULL,
    result TEXT NOT NULL CHECK (result IN (
        'read', 'empty', 'cut_short', 'not_found', 'rate_limited', 'timeout', 'unreachable', 'unexpected', 'failed'
    )),
    PRIMARY KEY (platform, board)
);

-- One row for each scheduled time that was started.
CREATE TABLE pulls (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    scheduled_at_ms BIGINT NOT NULL UNIQUE,
    started_at_ms BIGINT NOT NULL,
    finished_at_ms BIGINT,
    boards INTEGER NOT NULL CHECK (boards >= 0),
    boards_read INTEGER NOT NULL DEFAULT 0 CHECK (boards_read >= 0),
    postings_saved INTEGER NOT NULL DEFAULT 0 CHECK (postings_saved >= 0),
    postings_unmatched INTEGER NOT NULL DEFAULT 0 CHECK (postings_unmatched >= 0),
    postings_refused INTEGER NOT NULL DEFAULT 0 CHECK (postings_refused >= 0)
);

-- For each candidate a pull began with, the title matches the rules left out. `answers_mark` is a digest of the
-- candidate's answers that decide a match, as the pull began, so a later read can tell whether the pull used the ones
-- saved now.
CREATE TABLE pull_accounts (
    pull_id BIGINT NOT NULL REFERENCES pulls (id) ON DELETE CASCADE,
    account_id BIGINT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    answers_mark TEXT NOT NULL,
    left_out_by_location INTEGER NOT NULL DEFAULT 0 CHECK (left_out_by_location >= 0),
    left_out_by_other INTEGER NOT NULL DEFAULT 0 CHECK (left_out_by_other >= 0),
    PRIMARY KEY (pull_id, account_id)
);
