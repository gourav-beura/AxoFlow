# ADR-0062: Apply fills the employer's form in plain Chromium; AxoFlow does not submit it

Status: Accepted (2026-12-26). Changed by [ADR-0064](0064-fill-the-whole-form.md): the whole form is filled, menus are clicked and the résumé is uploaded. AxoFlow still does not submit. Changed by [ADR-0065](0065-take-over.md): you can take over a form and submit it yourself. Changed by [ADR-0069](0069-fill-missing-answers.md): you can fill missing text and choice answers on that held form before take-over. Changed by [ADR-0072](0072-share-live-control.md): after the first read you can operate the live page with Submit locked, then hand control back. Changed by [the search-picks ADR](pick-search-results.md): you can pick a search result on that held form.

## Context

[ADR-0061](0061-writer-and-reviewer.md) made Apply write a letter and nothing else. The person wants to press Apply on several jobs and watch the forms fill themselves, without typing. Nothing may be submitted before they have reviewed it, and no job here does that review yet.

## Decision

1. **Apply starts the fill.** Pressing Apply on a supported Greenhouse job types the saved contact details (first and last name, email, phone, LinkedIn, GitHub and website) into the employer's form. There is no second button. A name that is not exactly two words is left for the person, and so is every menu, file and written question.
2. **Up to 5 forms at once.** More wait their turn. Each has its own browser process, profile folder, virtual screen and state.
3. **Plain Chromium, not CloakBrowser** (supersedes [ADR-0003](0003-cloakbrowser.md)): `playwright-core` 1.66.1 (Apache-2.0) with the Chromium that belongs to it, and Debian's `xvfb`. No key, and nothing is done to hide automation.
4. **The browsers run on cephi-server**, in `apps/worker`, one container beside the backend with at most 6 processors and 8 GB (changes [ADR-0025](0025-two-hosts-grpc-nginx.md) and [ADR-0037](0037-tools-server-and-grpc.md)). The backend calls it over HTTP and JSON on `127.0.0.1:8161`, with a bearer token. The worker never calls the backend, and is told values without knowing whose they are.
5. **You submit after reviewing.** Submitting by AxoFlow is a later job. Take-over ([ADR-0065](0065-take-over.md)) lets you submit yourself from the dashboard. AxoFlow's own filling never submits.
6. **Fills, results and pictures are in the backend's memory only**, for at most 24 hours. There is no database change, the job's stage does not move, and no Claude call is made.

## AxoFlow does not submit

These blocks hold for every browser you have not taken over, and for AxoFlow's own filling after you have. [ADR-0065](0065-take-over.md) lifts some of them in that one browser while you are connected, so you can submit yourself. No setting turns them off:

1. The worker has no code that clicks a button or presses Enter. A test reads the source for it.
2. Every request other than `GET`, `HEAD` and `OPTIONS` is aborted, except to the CAPTCHA providers. The check is set on the whole browser before any page exists (`apps/worker/src/gate.ts`), as well as on the page, so no window or frame has a moment without it. Service workers are blocked. Outside CAPTCHA frames the page gets a `Worker` that runs nothing; a page that needs one does not work here.
3. After the form is read, every navigation of the page and of its frames is aborted, except a CAPTCHA frame's to a CAPTCHA host. A window that the page opens runs nothing (item 8).
4. In the page and its frames, `submit` events are stopped and `form.submit` and `form.requestSubmit` do nothing.
5. WebRTC, WebTransport and shared workers are removed from every window.
6. What the request check never sees is switched off where the browser starts (`apps/worker/src/browser.ts`), so no new frame or popup brings it back:
   - every `ws:` and `wss:` address goes to a proxy that is not there, so no page, frame or worker opens a WebSocket;
   - deferred fetches (`fetchLater`), `WebSocketStream`, shared workers, background fetch and push are off;
   - the browser sends no report of its own (Reporting API and Network Error Logging);
   - a sandboxed frame stays in its page's process. In a process of its own it got neither the page's script nor the request check;
   - prerendering and the browser's federated sign-in are off;
   - payment and picture-in-picture windows, which the browser opens by itself, are off.
7. The browser is never asked to close. Its whole process group is stopped and then killed, because a closing browser takes the checks off while the page's script still runs, and lets go requests it was holding. So no `pagehide` or `unload` script runs.
8. A window that the page or one of its frames opens is held before it loads or runs anything, and is never let go: the check asks each new window to wait for a debugger (`apps/worker/src/gate.ts`). Closing a window after it opened was too late. In the page and its frames `window.open` and the three-argument `document.open` open nothing; a window made another way that keeps its opener, such as a link with `rel="opener"`, also stops the opener's script, and that fill ends without it. A window that a CAPTCHA frame opens is closed while still held, so the frame carries on.

The page is not sandboxed. `Content-Security-Policy: sandbox` refuses windows too, but every frame inherits it, CAPTCHA frames among them, and a person must be able to solve a CAPTCHA.

WebRTC and WebTransport have no switch in this Chromium, so they rest on item 5 alone. Speculation rules and `<link rel="prefetch">` have no switch either: they can send a `GET` with no body that skips the request check, to a name that resolves. A test tries each of these ways against a local server (`apps/worker/test/escapes.test.mjs`). A new Chromium can add another way, so read that list again when the pinned `playwright-core` changes.

One limit stays: the page's own script can put typed text into an ordinary `GET`, a prefetch among them, to a listed host. That cannot be told from normal loading, so Home says beside Apply that the employer's page may see what is typed.

## The two walls

- **In the browser:** only the listed Greenhouse, font and CAPTCHA hosts resolve (`--host-resolver-rules`), and a request to an IP address is aborted. The lists are code, and no environment variable widens them.
- **Outside it:** `deploy/worker-firewall.sh` drops everything the worker's container network starts towards private, link-local and tailnet addresses and towards the server itself. The person installs it once with `sudo`. The container check in CI gives a private network an answering address in each of those ranges, and shows that the script's rules stop them and that they answer again without the rules.

The worker checks both at start and every 10 minutes. When either is missing it refuses to fill, and the dashboard says filling is not set up.

## CAPTCHAs

A visible, unsolved CAPTCHA stops only that form and tells the person. The worker never clicks, types in, reloads or removes anything in a CAPTCHA frame, and reads only whether the response field is filled. Solving it from the dashboard is take-over ([ADR-0065](0065-take-over.md)). A check is often served with status 403 or 429: such a page stays open for the person, and is not loaded again. A full-page CAPTCHA frame that shows nothing is not a CAPTCHA.

## A browser that the backend has let go

Every two seconds the backend lists the worker's open fills and ends any that it does not follow: one it has ended whose end the worker did not take, one whose start answer was lost, and one left from before a restart. So a stopped fill is told again until the worker closes it.

## The browser's sandbox is off

Chromium's own sandbox needs user namespaces, which the container does not allow with every capability dropped, `no-new-privileges` and Docker's default system call filter. So the container is the only wall around the page: a non-root user, a read-only root, no added capabilities, no secret but the worker's own token, and the network wall above.

## Why

A contact-details fill is the smallest step that shows several real forms being worked at once, with nothing that can be sent. Plain Chromium needs no key and no licence, and allows the parallel browsers that the free CloakBrowser key did not.

## Consequences

- Sites that refuse automated browsers will refuse this one. The person then applies in their own browser. Expect more of this when submitting is built.
- A worker that is itself killed cannot kill its browsers: each one sees its control pipe close and shuts down by itself. The container's init then ends every process. That no request leaves in between is not proven.
- Killed browsers leave dead processes for PID 1 to collect, so the container must keep `init: true`.
- A backend or worker restart loses the open pages. Nothing starts again by itself.
- Not verified when this was written: no real employer's form was opened by the build (the form address was checked by hand on 2026-12-26 for two employers, with no personal data); the firewall script has not been run on cephi-server; memory and processor use of five browsers on real pages is not measured; and the CAPTCHA rules are tested on fixture pages only.
