# ADR-0010: Guided mode for links the worker cannot fill

Status: Proposed

## Decision

When you send a job link, `add_job` says whether the worker has a filler for that platform.

- **Supported:** the job goes to the front of the queue. After you approve the brief, the worker fills the form while you watch in the live view, and you can take over at any point.
- **Not supported:** the job is guided. A read-only page reader lists the questions it can see, or you paste them. The Writer drafts an answer for each from your profile and answer bank, and the dashboard shows them as an answer sheet with a copy button per field. You fill the form yourself and press Mark submitted.

## Why

Most platforms are not in the first version, and a filler for each takes days. Guided mode needs only the Writer and the dashboard, so every link is useful from the first day. It also covers LinkedIn postings, which need your account.

## Consequences

- New stage `with_you`: a guided job goes from `awaiting_approval` to `with_you`, then to `submitted` when you confirm.
- Invariant 7 changes for guided jobs: your confirmation counts as proof, and the Tracker confirms later from the employer's email.
- The Writer's rules do not change: answers come only from the profile and answer bank, and unknown questions go to you.
- A job a filler cannot finish, for example at a CAPTCHA, can be handed to the same answer sheet.
