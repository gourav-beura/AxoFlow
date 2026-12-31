# ADR-0065: You can take over a filling form, finish it and submit it yourself

Status: Accepted (2026-12-28). Changed by [ADR-0071](0071-share-live-control.md): after the first read you can take shared control, edit with Submit locked, and hand control back. Take-over stays one-way.

## Context

[ADR-0062](0062-live-filling.md) and [ADR-0064](0064-fill-the-whole-form.md) fill a form and stop: a CAPTCHA, a question only the person can answer, or a finished form left them to start again in their own browser. Submitting by AxoFlow is still not built.

## Decision

1. **Take over** is offered on a held fill: one that needs you, is paused or is finished. From then the loop is over for that fill. The plan and every control but Stop are refused, and the 20, 10 and 2 minute limits no longer apply.
2. **Your input is the only new way to act on the page.** `apps/worker/src/hands.ts` is the only file that forwards a mouse, a key, a paste, a menu choice or a file, and the filling code does not import it. A test reads the source for this, and another for the backend's loop and stations, which name no take-over or input call.
3. **The block is lifted for that one browser, while your page is connected.** A connection is a renewal at most every 20 seconds. While lifted: your input is forwarded; requests that send data may go to `job-boards.greenhouse.io` and `boards.greenhouse.io` only; each file you attach may be uploaded once; navigation to those hosts and `submit` events work; new windows are closed. Every other wall stays. A blocked request is named to you by its host.
4. **It is held for 30 minutes** when you are away, and closed after 60 minutes without input, with a warning 5 minutes before. A form nobody took over is held 30 minutes too. A held form is never closed to make room: waiting jobs wait.
5. **One device has control.** Take over again moves it, and the other device's input is refused.
6. **The record.** `job_work.take_over` (migration 0011) holds `open`, `asked`, `submitted` or `not_submitted`, and is never cleared. The take-over is saved before the block is lifted; if the write fails, nothing is lifted. Taking over does not un-release the job, at any stage: a shortlisted one stays `started` so the Live tab stays after a reload. The Writer and Reviewer stop because pickup skips a taken-over job, not because the queue changed. A browser that closes with nothing sent, or your answer that it did not go through, leaves it released so Fill again is offered. One that sent something, or was lost, asks "Did you submit it?". While it asks, and after yes, the job is not filled again or taken back, and no letter is written. A yes moves it to `submitted` by you, marked maybe submitted, on your word alone; no email is checked.
7. **What you type is nowhere.** It goes to the worker and is in no database row, log line, trace or error report.
8. **Transport is HTTP**: ordered input batches, one in flight, and pictures by the long poll that exists. No new package. The page is laid out at your screen's size. The dashboard sends `Content-Security-Policy: frame-ancestors 'none'`, so no page can frame it and steer a press onto Submit.

## Limits

- While the block is lifted, the employer's own page script can send what is in the form to the two listed hosts, and can submit it without your press. Its sends elsewhere are still refused. "Did you submit it?" covers a send you did not press.
- The two send hosts are not verified against a real submit. A real form that needs another host shows the blocked host, and is finished in your own browser until the list is changed.

## Changes to earlier decisions

[ADR-0062](0062-live-filling.md)'s "AxoFlow does not submit" and [ADR-0064](0064-fill-the-whole-form.md)'s "AxoFlow still does not submit" hold for AxoFlow's own acts, and for every browser you have not taken over. [ADR-0033](0033-postgres-adapter-and-stage-rules.md)'s move table gains "You submitted the form".

## Consequences

The first real submit through this is the person's to try. Submitting by AxoFlow, review in batches and more platforms are later jobs.
