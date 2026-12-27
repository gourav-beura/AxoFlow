// The check on the whole browser, set before any page exists (docs/adr/0062-live-filling.md). A check set on a page or
// a context is added to a new window after it has opened, and its script can run first. This one covers every window,
// frame and worker from its first request.

import type { Browser, CDPSession } from "playwright-core";

import { requestAllowed } from "./hosts.ts";
import type { Hosts } from "./hosts.ts";

/**
 * Sent with every document. A sandboxed page opens no window, and every frame inside it is sandboxed too, so there is
 * no second window for a block to be late for. The browser refuses the window itself: nothing waits for the worker.
 */
const SANDBOX = "sandbox allow-scripts allow-same-origin allow-forms allow-modals";

/** A redirect has no body and makes no document. */
const REDIRECTS = [301, 302, 303, 307, 308];

interface Paused {
  requestId: string;
  request: { method: string; url: string };
  resourceType: string;
  responseStatusCode?: number;
  responseErrorReason?: string;
  responseHeaders?: { name: string; value: string }[];
}

async function answer(session: CDPSession, hosts: Hosts, event: Paused): Promise<void> {
  const { requestId, request, responseStatusCode: status, responseErrorReason: error } = event;
  if (status === undefined && error === undefined) {
    if (requestAllowed(hosts, request.method, request.url)) await session.send("Fetch.continueRequest", { requestId });
    else await session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    return;
  }
  if (status === undefined || event.resourceType !== "Document" || REDIRECTS.includes(status)) {
    await session.send("Fetch.continueResponse", { requestId });
    return;
  }
  // The header counts only on an answer given in full: one added to the server's answer is not read.
  const { body, base64Encoded } = await session.send("Fetch.getResponseBody", { requestId });
  const kept = (event.responseHeaders ?? []).filter((header) => !/^content-(encoding|length)$/i.test(header.name));
  await session.send("Fetch.fulfillRequest", {
    requestId,
    responseCode: status,
    responseHeaders: [...kept, { name: "Content-Security-Policy", value: SANDBOX }],
    body: base64Encoded ? body : Buffer.from(body).toString("base64"),
  });
}

/** Puts the check on the browser. The session is never detached: the check ends only when the browser is killed. */
export async function gate(browser: Browser, hosts: Hosts): Promise<CDPSession> {
  const session = await browser.newBrowserCDPSession();
  session.on("Fetch.requestPaused", (event) => {
    // What cannot be answered as it should be is not sent on.
    void answer(session, hosts, event).catch(() =>
      session.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }).catch(() => undefined),
    );
  });
  await session.send("Fetch.enable", {
    patterns: [
      { urlPattern: "*", requestStage: "Request" },
      { urlPattern: "*", resourceType: "Document", requestStage: "Response" },
    ],
  });
  return session;
}
