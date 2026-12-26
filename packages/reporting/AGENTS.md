# Reporting

The adapter for error and usage reports ([ADR-0057](../../docs/adr/0057-reporting-through-the-backend.md)). It is the crate `axoflow-reporting`, layer `adapter`. It depends on no workspace crate.

- `src/lib.rs`: `Reporter`, the closed types it takes, the 10 minute memory of errors, one queue and sender thread for each service, and the check.
- The backend's `job_scoring` kind ([ADR-0058](../../docs/adr/0058-match-scores.md)) has no text.
- `src/address.rs`: which addresses are accepted.
- `src/glitchtip.rs`: the DSN and the Sentry envelope.
- `src/umami.rs`: the settings and the page view.

## Rules

- `Reporter`'s functions take closed types, never free text, except the route pattern, the panic's file and a browser frame's file name, which are checked. Do not add a field that can hold an error's message, an address a person opened, an account or anything they typed. The email that Langfuse gets as its user ID never comes here.
- Of the 256 errors remembered, browser errors take at most 128, so a signed-in browser cannot stop the backend's own errors from being sent.
- Reporting never slows or fails the caller: a full queue drops the report, and nothing is retried or saved.
- A log line names the service and the kind of failure only: no address, key, ID or reply text. `Debug` output holds none of them.
- A send follows no redirect and reads no proxy setting.
- Read no environment variable here. The settings come from the app.
- Its tests run against a local listener. No test reaches a GlitchTip or an Umami.
