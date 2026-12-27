// The checks on the whole browser, set before any page exists (docs/adr/0062-live-filling.md). A check set on a page or
// a context is added to a new window after it has opened, and its script can run first. These cover every window, frame
// and worker from its first request.

import type { Browser, CDPSession } from "playwright-core";

import { isCaptchaUrl, requestAllowed } from "./hosts.ts";
import type { Hosts } from "./hosts.ts";

const READS = ["GET", "HEAD", "OPTIONS"];

/** A read goes on to the resolver, which knows no name off the list. Anything that can carry a body is judged here. */
async function judge(session: CDPSession, hosts: Hosts, requestId: string, method: string, url: string): Promise<void> {
  if (READS.includes(method) || requestAllowed(hosts, method, url)) {
    await session.send("Fetch.continueRequest", { requestId });
  } else {
    await session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
  }
}

/**
 * A new window waits for every debugger that asked it to before it loads or runs anything. The worker's own page has no
 * opener and is let go. One that a page opened is never let go: it stays empty until the browser is killed. One that a
 * CAPTCHA frame opened is closed, so that the frame that asked for it carries on.
 */
async function hold(session: CDPSession, hosts: Hosts, sessionId: string, target: Opened): Promise<void> {
  if (target.openerId === undefined) {
    await session.send("Target.detachFromTarget", { sessionId });
    return;
  }
  if (target.openerFrameId === undefined) return;
  const { targetInfo } = await session.send("Target.getTargetInfo", { targetId: target.openerFrameId });
  if (isCaptchaUrl(hosts, targetInfo.url)) await session.send("Target.closeTarget", { targetId: target.targetId });
}

interface Opened {
  targetId: string;
  openerId?: string;
  openerFrameId?: string;
}

/** Puts the checks on the browser. The session is never detached: they end only when the browser is killed. */
export async function gate(browser: Browser, hosts: Hosts): Promise<CDPSession> {
  const session = await browser.newBrowserCDPSession();
  session.on("Fetch.requestPaused", ({ requestId, request }) => {
    // What cannot be answered as it should be is not sent on.
    void judge(session, hosts, requestId, request.method, request.url).catch(() =>
      session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => undefined),
    );
  });
  session.on("Target.attachedToTarget", ({ sessionId, targetInfo }) => {
    // A window that cannot be dealt with stays held.
    void hold(session, hosts, sessionId, targetInfo).catch(() => undefined);
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  await session.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
    filter: [{ type: "page" }],
  });
  return session;
}
