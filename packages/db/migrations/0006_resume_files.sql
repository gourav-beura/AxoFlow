-- A résumé's file moves to the object store (docs/adr/0049-resume-files-in-minio.md). A row holds either the PDF, as
-- before, or the name, size and SHA-256 of the stored file, never both. No row is rewritten here: the move is a command
-- that reads each stored file back before it empties the column. The column stays, so that older backups restore.

ALTER TABLE resumes ALTER COLUMN pdf DROP NOT NULL;
ALTER TABLE resumes ADD COLUMN storage_key TEXT UNIQUE;
ALTER TABLE resumes ADD COLUMN size_bytes BIGINT CHECK (size_bytes BETWEEN 1 AND 5242880);
ALTER TABLE resumes ADD COLUMN sha256 TEXT CHECK (sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE resumes ADD CONSTRAINT resumes_one_place CHECK (
    (pdf IS NOT NULL AND storage_key IS NULL AND size_bytes IS NULL AND sha256 IS NULL)
    OR (pdf IS NULL AND storage_key IS NOT NULL AND size_bytes IS NOT NULL AND sha256 IS NOT NULL)
);
-- The backup scripts read and check a file by its name, so a name has one shape and ends in the file's SHA-256.
ALTER TABLE resumes ADD CONSTRAINT resumes_file_name_shape CHECK (
    storage_key IS NULL
    OR (storage_key ~ '^resumes/[0-9a-f]{32}-[0-9a-f]{64}$' AND right(storage_key, 64) IS NOT DISTINCT FROM sha256)
);
