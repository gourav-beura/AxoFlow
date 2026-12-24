-- The candidate's profile and the résumé it was read from (docs/adr/0044-resume-reading-and-profile.md). Additions only:
-- nothing here touches the jobs, their history, their claims or the settings.

CREATE TABLE resumes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    file_name TEXT NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
    -- The PDF as it was uploaded, at most 5 MiB.
    pdf BYTEA NOT NULL CHECK (octet_length(pdf) BETWEEN 1 AND 5242880),
    uploaded_at_ms BIGINT NOT NULL
);

-- One profile at most. The details are one document because they are read and saved whole; the adapter checks them
-- through the core's types on every read and write.
CREATE TABLE profile (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    version BIGINT NOT NULL CHECK (version >= 1),
    details JSONB NOT NULL CHECK (jsonb_typeof(details) = 'object'),
    resume_id BIGINT REFERENCES resumes (id),
    saved_at_ms BIGINT NOT NULL
);
