# Worker client

The crate `axoflow-worker-client`, layer `adapter`. It calls the apply worker ([apps/worker](../../apps/worker/AGENTS.md)) and turns its JSON into typed values ([ADR-0062](../../docs/adr/0062-live-filling.md)). [Engineering rules](../../docs/engineering-rules.md) apply.

- It reaches one address only: `http://` on a loopback IP address, with the token. No redirect is followed and no proxy is read.
- No error holds the address, the token, a value or a body.
- Its tests read the samples in `apps/worker/samples/`, which the worker's tests read too. Change both sides together.
