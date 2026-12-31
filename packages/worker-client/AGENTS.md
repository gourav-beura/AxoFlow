# Worker client

The crate `axoflow-worker-client`, layer `adapter`. It calls the apply worker ([apps/worker](../../apps/worker/AGENTS.md)) and turns its JSON into typed values ([ADR-0062](../../docs/adr/0062-live-filling.md)). [Engineering rules](../../docs/engineering-rules.md) apply.

- It reaches one address only: `http://` on a loopback IP address, with the token. No redirect is followed and no proxy is read.
- A plan carries the values to choose, type or search, and the résumé file's bytes; `finish` ends a filled form ([ADR-0064](../../docs/adr/0064-fill-the-whole-form.md)). `person_fill` puts the person's missing answers into a held finished form. `person_matches` types a query into a search box and returns the option texts. `inspect` reads live values for the gate; those values are not logged. `submit` asks the worker to click Submit once after the backend has saved `submitting`.
- No error holds the address, the token, a value or a body.
- Its tests read the samples in `apps/worker/samples/`, which the worker's tests read too. Change both sides together.

`src/hands.rs` holds the calls of a take-over ([ADR-0065](../../docs/adr/0065-take-over.md)). Its input and file types print no value in `Debug`.
