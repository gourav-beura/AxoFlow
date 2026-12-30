# Résumé

The Claude API adapter (`layer = "adapter"`): the bytes of a PDF résumé in, the core's `profile::Details` or a typed error out. It depends on `axoflow-pipeline` only, and it is the only code that talks to the Claude API. [Engineering rules](../../docs/engineering-rules.md) apply, and the choice of model, request and limits is in [ADR-0044](../../docs/adr/0044-resume-reading-and-profile.md).

- `src/request.rs`: the one request. The model is `MODEL`. No tools, no Files API. When you change the text of `INSTRUCTION`, raise `INSTRUCTION_VERSION` and update the record in `tests/reading.rs` ([ADR-0056](../../docs/adr/0056-trace-users-and-sessions.md)).
- `src/reply.rs`: the answer's type. The JSON schema is derived from it, with every property required.
- `src/lib.rs`: `ClaudeReader`. One retry, 120 seconds for the whole call, and output only when the model stopped with `end_turn`.
- `src/trace.rs`: the record of a call ([ADR-0055](../../docs/adr/0055-langfuse-traces.md)): the instruction, the PDF's size, the tokens of each attempt, and what the app keeps of the answer, with contact details and links replaced and any text that may hold an ID number left out. The account's email is the trace's user ID, which the app adds; it is still replaced in this content. The must-redact cases are tables in `tests/reading.rs`. `read` returns it with the result. The PDF is never part of it.
- `src/score.rs`: match scoring through the Message Batches API ([ADR-0058](../../docs/adr/0058-match-scores.md)). The create call is never retried (`max_retries(0)`), because each try has its own reservation. When you change the text of `INSTRUCTION`, raise `SCORE_INSTRUCTION_VERSION`.
- `src/redact.rs`: the removal of contact values and texts that may hold an ID number, used by traces and by the scoring request. In a scoring request's answers only, the city, region and country stay (ADR-0058).
- `src/error.rs`: the kinds of failure. An error holds the kind and the API's request ID, never the key, the résumé, the reply or the SDK's text.

## Rules

- No test reaches the real API. Use the SDK's mock client (`ClaudeReader::with_client`), with an invented key.
- A new field of the answer that can hold a contact detail is added to the replaced ones in `src/trace.rs`, with a test.
- Read no environment variable here. The key comes from the app's `src/settings.rs`.
- Before you change the request, check the model, the parameters and the stop reasons against the Claude docs.
- `src/letter.rs` and `src/review.rs` make the Writer and Reviewer calls ([ADR-0061](../../docs/adr/0061-writer-and-reviewer.md)): one try, no fallbacks. When you change an instruction, raise its version constant. `ClaudeLetters::at` is for tests that run a stand-in service.
- `src/form.rs` makes the four calls of filling a form ([ADR-0064](../../docs/adr/0064-fill-the-whole-form.md)): one try each, the employer's words in one data block with contact values, the street and the postal code removed, and no reply member that could name an address, a selector or an action. When you change an instruction, raise `FORM_INSTRUCTION_VERSION`.
