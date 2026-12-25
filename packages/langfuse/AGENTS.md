# Langfuse

The adapter for the trace viewer ([ADR-0055](../../docs/adr/0055-langfuse-traces.md)). It is the crate `axoflow-langfuse`, layer `adapter`. It takes the core's `model_call::ModelCall` with its times and sends one span as OTLP JSON.

- `src/body.rs`: the JSON and its Langfuse attribute names. Input and output are cut to 64 KiB here.
- `src/lib.rs`: the settings, the queue of at most 100 traces, the send with its one retry, and the stop.

## Rules

- Sending never slows or fails the caller: `Exporter::send` returns at once, and a full queue drops the trace.
- No error, log line or `Debug` output holds the key, the address, an input or an output.
- The client follows no redirect and reads no proxy setting, so the key goes to the configured address only, which must be on loopback.
- It builds no input or output text. The caller passes only what may be recorded.
- Read no environment variable here. The settings come from the app.
- Before you change a header or an attribute, check Langfuse's [OpenTelemetry page](https://langfuse.com/integrations/native/opentelemetry).
- Its tests run against a local listener. No test reaches a Langfuse.
