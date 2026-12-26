# ADR-0055: Every model call is traced to a self-hosted Langfuse at /llmops

Status: Accepted (2026-12-25)

Note: [ADR-0056](0056-trace-users-and-sessions.md) adds the account's email as the user ID, a session per sign-in, the release, tags and the instruction's version, and a 30-day TTL on ClickHouse's query log. The other decisions here are unchanged.

## Context

AxoFlow calls Claude to read a résumé, and will call it to rank jobs. Nothing showed what a call was asked, what it answered, how long it took or what it cost. A résumé holds contact details, and the server is shared with other apps.

## Decision

- **Langfuse 4.105.0, self-hosted on cephi-server** in six containers (web, worker, ClickHouse, Postgres, Redis, MinIO), separate from AxoFlow's own database and file store. Images are pinned by digest, each service has a memory and CPU limit (16 GiB in all, with no swap on top), and only the web service publishes a port, on loopback (8151).
- **At `https://cephilab.tail6bc98a.ts.net/llmops`**, through the shared nginx on `:443`, with the path not stripped. The published web image cannot run under a path ([custom base path](https://langfuse.com/self-hosting/configuration/custom-base-path)), so the web image is built on the server from the source at the release's commit, with `NEXT_PUBLIC_BASE_PATH=/llmops`. The worker uses the published image of the same release.
- **The backend sends one trace per call** as OTLP over HTTP in JSON, from a new adapter crate, `packages/langfuse`, to `http://127.0.0.1:8151/llmops/api/public/otel/v1/traces`. It uses no Langfuse or OpenTelemetry SDK and adds no outside dependency. AxoFlow computes the cost from a price table in the core, so a trace and a later spend cap count the same way.
- **A résumé's text is redacted before it is sent.** The output is built from what the app keeps of the reply (`read_details`), so what the app removes, such as a labelled ID number, is not in it. The contact fields, the address and the project links are removed, with their repeats. A passport, ID or Social Security number is never collected, and one with no label cannot be told from other digits, so a text with six or more digits and no word between them, or a long word that mixes letters and digits, is left out whole. A year counts like other digits. The only exceptions are a stretch that is wholly a range of two years joined by a dash (`2019 - 2023`), a month and year (`01/2019`), or a standard's number and year after `ISO` or `IEC` (`27001:2013`). The PDF is never sent: the input is the instruction and the PDF's size.
- **No generic name on the shared network.** Only the web service joins it, and every service's name starts with `axoflow-langfuse-`, because Compose gives a service its name as an address on each network it joins and Docker sets no order between networks.
- **Tracing never slows or fails a request.** Traces wait in a queue of 100 in memory, a send has 5 seconds, and it is retried once only for a failure that a second try can mend. Losing traces is logged once, with a count at recovery.
- **Retention is 30 days**, by a ClickHouse TTL and a MinIO expiry rule that the setup script sets and reads back. Langfuse's own retention setting needs a paid licence.
- **No backup, and usage reports to Langfuse are off.** Updates are by hand.

## Why

Traces help to find why a reading went wrong and what it cost. They are not a record the product depends on, so they may be lost, and a spend cap must count from AxoFlow's own database. Self-hosting keeps the résumé's details on this server. The person chose the `/llmops` address over a port of its own after hearing its costs.

## Accepted risks

- **Shared origin.** Langfuse has the same browser origin as the other apps on `:443` (Forgejo, GlitchTip, Umami, `/jobs/`). A script injected into one of them can act as the person signed in to Langfuse, and the other way round. A cookie path does not stop this.
- **No limit per device.** Tailscale policy works on ports, and `:443` is shared, so every device that reaches it reaches Langfuse. Langfuse's login is the protection. So sign-up is closed right after the first account, a session lasts one day, and the cookies are `HttpOnly`, `Secure`, `SameSite=Lax` and limited to the path `/llmops`, as Langfuse sets them.
- **A rebuild at each upgrade.** The web image is AxoFlow's own build. The Dockerfile at that commit takes some of its base images by tag, so two builds need not be identical.
- A program on cephi-server can reach the loopback port and the backend's `backend.env` holds the project's secret key.
- Redaction removes what it recognizes. A name of a person in a description can stay. An ID number written in words, or split by words, is not recognized, and one of eight digits written as two rising years with a dash (`2012-2019`) is read as a date range. Some date forms, such as `2019, 2021`, lose their text. A highlight with a large number, such as an amount of money, is lost from the trace.

## Later

[ADR-0058](0058-match-scores.md) added a trace for each scoring result: task `score-job`, tag `scoring`, the batch price, and no profile or posting text in its input.
