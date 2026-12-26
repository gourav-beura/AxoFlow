-- The answers to the questions application forms ask (docs/adr/0046-application-answers.md). Additions only: nothing
-- here touches an existing table. A question that was never asked has no row.

CREATE TABLE application_answers (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    question TEXT NOT NULL CHECK (question ~ '^[a-z_]{1,60}$'),
    country TEXT CHECK (country ~ '^[A-Z]{2}$'),          -- NULL: the question has no country
    state TEXT NOT NULL CHECK (state IN ('answered', 'declined')),
    answer TEXT[],
    saved_at_ms BIGINT NOT NULL,
    UNIQUE NULLS NOT DISTINCT (question, country),
    CHECK ((state = 'answered') = (answer IS NOT NULL)),
    CHECK (answer IS NULL OR (cardinality(answer) >= 1 AND array_position(answer, NULL) IS NULL))
);
