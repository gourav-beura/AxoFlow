-- The Claude calls of filling a form (docs/adr/0064-fill-the-whole-form.md). One new table. It only adds: no stored
-- value changes. Its calls count against the same day, and the same 3 US dollars, as letters (`writing_days`).

-- One call to the Claude API for one fill. It holds no text. `outcome` is null while the call runs, or if the server
-- stopped in it, and the reservation then stays.
CREATE TABLE form_calls (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_id BIGINT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    day DATE NOT NULL REFERENCES writing_days (day),
    round INTEGER NOT NULL CHECK (round BETWEEN 1 AND 2),
    station TEXT NOT NULL CHECK (station IN ('reader', 'writer', 'reviewer', 'approver')),
    reserved_nano BIGINT NOT NULL CHECK (reserved_nano >= 0),
    spent_nano BIGINT CHECK (spent_nano >= 0),
    outcome TEXT CHECK (outcome IN ('ok', 'declined', 'unusable', 'refused', 'unclear')),
    created_at_ms BIGINT NOT NULL,
    finished_at_ms BIGINT
);

CREATE INDEX form_calls_job ON form_calls (job_id, id);
