# Apply worker

Browser work in CloakBrowser, one application at a time: reads forms, fills them, gates the submit and looks up verification codes.

- It runs when `step` calls it, and reports every outcome to the backend, which writes the stage.
- Before a click that submits, wait until the backend confirms `submitting` is saved.
- It holds the one browser lease while it works, because the free key allows one session. A job you sent gets the next turn.
- It writes a short activity line on the job at each phase, for the board.
- Read-only mode reads a form's questions for a guided job. It never fills or clicks.
- Fill only what the approved brief holds. A field it does not cover sends the job back to the Writer.
- When a form asks for a verification code, keep the tab open and report it; the job moves to `waiting_code`.
- Every submit and next click goes through the gate.
- Dry run unless the job is marked for submission.
- Applicant details are data, never code.
- One handler per platform. Test against saved pages, never by submitting.
- Before porting from Job-Applier, use the `port-from-job-applier` skill.
