-- Accounts and sessions, and an owner for the profile, the résumés and the answers (docs/adr/0047-accounts.md). No row
-- is removed or rewritten here: the stored rows keep a NULL owner until the first account is created, which claims them
-- in its own transaction. The jobs tables do not change.

CREATE TABLE accounts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Trimmed and in lower case, as the core's check_email returns it.
    email TEXT NOT NULL UNIQUE CHECK (char_length(email) BETWEEN 3 AND 254),
    -- An Argon2id PHC string.
    password_hash TEXT NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
    is_first BOOLEAN NOT NULL,
    created_at_ms BIGINT NOT NULL
);

-- One first account at most.
CREATE UNIQUE INDEX accounts_one_first ON accounts (is_first) WHERE is_first;

CREATE TABLE sessions (
    token_sha256 BYTEA PRIMARY KEY CHECK (octet_length(token_sha256) = 32),
    account_id BIGINT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    expires_at_ms BIGINT NOT NULL
);

CREATE INDEX sessions_account ON sessions (account_id);

-- One reset code for each account at most: a new one replaces it.
CREATE TABLE reset_codes (
    account_id BIGINT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
    code_sha256 BYTEA NOT NULL CHECK (octet_length(code_sha256) = 32),
    expires_at_ms BIGINT NOT NULL
);

ALTER TABLE resumes ADD COLUMN account_id BIGINT REFERENCES accounts (id);
ALTER TABLE resumes ADD CONSTRAINT resumes_id_account_key UNIQUE (id, account_id);

-- The single row's id goes; an account has one profile at most, and so does "no owner yet".
ALTER TABLE profile DROP COLUMN id;
ALTER TABLE profile ADD COLUMN account_id BIGINT REFERENCES accounts (id);
ALTER TABLE profile ADD CONSTRAINT profile_account_key UNIQUE NULLS NOT DISTINCT (account_id);
-- A profile with an owner can only link that owner's résumé.
ALTER TABLE profile ADD CONSTRAINT profile_own_resume
    FOREIGN KEY (resume_id, account_id) REFERENCES resumes (id, account_id);

ALTER TABLE application_answers ADD COLUMN account_id BIGINT REFERENCES accounts (id);
ALTER TABLE application_answers DROP CONSTRAINT application_answers_question_country_key;
ALTER TABLE application_answers ADD CONSTRAINT application_answers_account_question_country_key
    UNIQUE NULLS NOT DISTINCT (account_id, question, country);
