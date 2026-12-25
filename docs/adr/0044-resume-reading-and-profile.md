# ADR-0044: The profile is read from a résumé by Claude, checked by you, and saved through the dashboard's first writes

Status: Accepted (2026-12-23)

Note: [ADR-0049](0049-resume-files-in-minio.md) moves the PDF's bytes from `resumes` to MinIO, and adds a download and a preview of your own résumé.

Note: [ADR-0047](0047-accounts.md) gives each profile and résumé an owner, so there is one profile for each account, not one in all, and each write also needs a session.

Note: [ADR-0055](0055-langfuse-traces.md) sends a redacted trace of each reading to a Langfuse on cephi-server, which keeps it for 30 days.

## Context

AxoFlow had nowhere to keep the candidate's own details, yet every application must be answered from the profile ([ARCHITECTURE.md](../../ARCHITECTURE.md), invariant 5). Filling a long form by hand is slow, and a résumé already holds most of it. The dashboard answered reads only ([ADR-0041](0041-dashboard-address-and-login.md)).

## Decision

- **Flow.** You upload a PDF, a Claude model reads it, you check and edit the form, and Save stores the profile. A reading never changes the profile.
- **Model.** Claude Opus 5.6 (`claude-opus-5-6`), through the official Rust SDK (`anthropic` 0.5): one request, no tools, no Files API, the PDF as a document block, the answer held to a JSON schema, effort `medium`, at most 16,000 output tokens, `fallbacks: "default"`, at most one retry and 120 seconds in all. Output is used only when the model stopped with `end_turn`. It costs $4 per million input tokens and $20 per million output tokens; a two-page résumé is about 3 to 4 cents in input, and each attempt is capped at 32 cents of output.
- **Crates.** `packages/resume` is the only code that talks to the Claude API. The rules (cleaning, limits, required fields, links, ID numbers) are in the core, `packages/pipeline/src/profile.rs`. The app has the `ResumeParser` trait with the adapter and the tests' fake.
- **Storage.** One profile row (`CHECK (id = 1)`) with the details as one `JSONB` object and a version, and the PDF's bytes in `resumes` (migration 0003). A save names the version it was loaded from; a stale one is refused. A new upload removes uploads that were never saved, and a save that links a résumé removes every other.
- **Writes.** Each write passes the login and `Host` check, then needs exactly one `Origin` that is the dashboard's own (`https://` and the allowed `Host`, or `http://` for loopback), then `Content-Type: application/json`, then a size limit and strict JSON.
- **Key.** `ANTHROPIC_API_KEY`, read in the backend's settings only. Without it the server runs, reading is off and the form works by hand. The client is built with `Client::new`, so no other `ANTHROPIC_*` variable changes where a résumé goes.
- **PDF only.** Claude does not take DOCX in a document block, and converting it would add two dependencies for a file any editor can export as PDF.

## Accepted risks

- The dev server now holds real personal data. [ADR-0041](0041-dashboard-address-and-login.md)'s two accepted risks (an unlocked device, and a program on cephi-server that claims the login) now expose the profile.
- The CI deploy key can read `backend.env`, which holds the API key.
- The profile and résumé are in the database backups on the same server, unencrypted and readable by `cephi` only. A replaced résumé stays there until those files are pruned.
- The PDF is stored whole and sent whole to Anthropic, so an ID number inside it is stored and sent, although it never enters the profile. The page warns first.
- The model needs 30-day data retention at Anthropic. An organization set to zero retention gets an error instead.
- No automatic check compares the values with the PDF. Your review is the check.

## Revisit

- Before prod: an encrypted copy of the backups elsewhere, a restricted deploy key, and these risks.
- When Scout or Writer read the profile: each station gets only what is in its pack, without contact details it does not need.
