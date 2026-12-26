# ADR-0057: Errors and page views go to GlitchTip and Umami through the backend

Status: Accepted (2026-12-25)

## Context

[ADR-0016](0016-glitchtip-umami.md) decided that AxoFlow reports errors to GlitchTip and dashboard use to Umami, and nothing was built. The backend wrote failures to its container log only, and an error in the browser was seen by nobody. Both services already run on cephi-server, shared with Anydea, under `/errors/` and `/analytics` of its `:443` address.

The dashboard sends a small report of a fixed shape to its own backend, and the backend sends to both services. The browser never contacts GlitchTip or Umami and never holds their settings.

## Decision

1. **Our own code, no Sentry SDK and no Umami script.** A small crate, `packages/reporting`, sends one JSON message to each service with the HTTP client the feeds already use. The Sentry browser SDK records page addresses, requests with their query strings, clicks and console lines by default, and the Umami script reads the address and the page title itself. Our messages hold only the fields listed in the code. There are no breadcrumbs, source maps, traces or logs. The SDK can replace the sender later if those are wanted.
2. **Browser reports go through the backend.** Personal data is checked in one place, no DSN is in the page or the public repo, and a setting changes without a new build. An error before login, or while the backend is down, is not reported.
3. **Error messages are never sent, only their kind and place.** An error's text can hold a typed value or an address. GlitchTip gets the kind of error, the page name, and the script file and line. Scripts are minified, so finding the source line takes a rebuild of the same version.
4. **Usage means page views only.** Umami gets one of five page names: Home, Jobs, Job, Profile, Other. It gets no job number, search, filter, button press, account, device or browser detail. The backend sends the views, so Umami shows page counts but not separate visitors, and all views look like one Linux computer.
5. **A wrong setting turns that one service off** and writes one line that names the setting. It does not stop AxoFlow.
6. **Reports can be lost.** Nothing is retried or saved to disk. A report is dropped when its service is down, too many wait, or the backend stops.
7. **The same error is sent at most once every 10 minutes**, so GlitchTip's count is lower than the real one.
8. **Dev only.** The sample site at `/jobs/` reports nothing. Prod gets its own project and website when it has a backend.

The email that Langfuse gets as a trace's user ID ([ADR-0056](0056-trace-users-and-sessions.md)) goes to neither service. The reporter takes no account and no free text.

## How

- The release of an event is `AXOFLOW_RELEASE`, the commit that the image sets, as on a trace.
- The DSN's key is sent in the `X-Sentry-Auth` header, so it is in no access log. The project must be a whole number above 0: the shared nginx sends any `/errors/api/<32 hex characters>/envelope/` address to Anydea's project.
- Addresses must be `https`. Plain `http` is accepted for this machine only, which the tests use.
- Umami silently drops senders that its bot check matches, so the backend sends a `User-Agent` that passed it, and `check-reporting` counts Umami's `{"beep":"boop"}` answer as a failure.
- Each service has its own thread and a queue of 64. A send has 5 seconds, follows no redirect and reads no proxy setting.

## Later

[ADR-0058](0058-match-scores.md) added one kind of backend report, `job_scoring`, with no text.
