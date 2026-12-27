-- The company name a board sends, kept beside the stored company (docs/adr/0064-readable-company-names.md). The stored
-- company stays the board's web name, which identifies the posting. NULL when the board sends no name, and for a
-- posting added by hand.
ALTER TABLE postings ADD COLUMN company_name TEXT CHECK (char_length(company_name) BETWEEN 1 AND 200);
