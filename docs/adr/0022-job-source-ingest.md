# ADR-0022: Job sources: own feeds in Rust, career-ops as an adapter process

Status: Accepted (2026-12-21)

Note: [ADR-0051](0051-job-ingest.md) builds the company-feed pull inside the Rust backend.

## Decision

- The Rust backend reads the four company feeds (Greenhouse, Lever, Ashby, Workday) and runs web search itself.
- career-ops adapters come later, run as a separate process. It only returns jobs. The Rust backend is the only thing that saves them.
- Web search covers only the application-system platforms, once a day. The company feeds keep their three runs a day.

## Why

Ingest is Rust ([ADR-0019](0019-typescript-worker.md)) and the career-ops adapters are JavaScript. Four feeds and one search call are small enough to write again, and a separate process gives the rest of the adapters without a second writer of the database. Web searches are a limited resource.

## Consequences

- The repo gets a second JavaScript service when the adapters are added, and a job format shared between it and the backend.
- Platforms that are not application systems (LinkedIn, Glassdoor, job boards, generic careers pages) are not web searched.
- Once a day still uses up the 2,500 free searches: with 27 platforms, 3 titles and one page each, that is 81 searches a day, about 30 days. Paying needs your yes.
