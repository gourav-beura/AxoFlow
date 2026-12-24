# Résumé

The Claude API adapter (`layer = "adapter"`): the bytes of a PDF résumé in, the core's `profile::Details` or a typed error out. It depends on `axoflow-pipeline` only, and it is the only code that talks to the Claude API. [Engineering rules](../../docs/engineering-rules.md) apply, and the choice of model, request and limits is in [ADR-0044](../../docs/adr/0044-resume-reading-and-profile.md).

- `src/request.rs`: the one request. The model is `MODEL`. No tools, no Files API.
- `src/reply.rs`: the answer's type. The JSON schema is derived from it, with every property required.
- `src/lib.rs`: `ClaudeReader`. One retry, 120 seconds for the whole call, and output only when the model stopped with `end_turn`.
- `src/error.rs`: the kinds of failure. An error holds the kind and the API's request ID, never the key, the résumé, the reply or the SDK's text.

## Rules

- No test reaches the real API. Use the SDK's mock client (`ClaudeReader::with_client`), with an invented key.
- Read no environment variable here. The key comes from the app's `src/settings.rs`.
- Before you change the request, check the model, the parameters and the stop reasons against the Claude docs.
