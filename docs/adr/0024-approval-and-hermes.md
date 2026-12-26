# ADR-0024: One approval, Hermes' model and Run now

Status: Accepted (2026-12-21)

## Decision

- A brief is approved once, after the Reviewer passes it and before the form is filled. There is no second approval before Submit; the gate checks the filled form.
- A question the brief does not answer sends the job back to be written and reviewed, and it needs approval again.
- Hermes uses the model already downloaded on the host and served by Magnitude: Qwen4 35B A3B, a 2-bit quantization.
- Run now and a link sent from the dashboard are picked up by the pre-check, so they can wait up to 5 minutes.

## Why

One approval keeps batches of 50 or more a day practical. The local model is already on the host and costs nothing for each call.

## Consequences

Whether this model is reliable enough at calling tools to run the loops is not tested. The station agents' models are a separate choice and are not decided.
