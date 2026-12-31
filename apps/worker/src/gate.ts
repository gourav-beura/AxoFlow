// The checks on the whole browser, set before any page exists (docs/adr/0062-live-filling.md). A check set on a page or
// a context is added to a new window after it has opened, and its script can run first. These cover every window, frame
// and worker from its first request.

import type { Browser, CDPSession } from "playwright-core";

import { isCaptchaUrl, isRestricted, requestAllowed } from "./hosts.ts";
import type { Hosts, Lift, UploadWindow } from "./hosts.ts";

const READS = ["GET", "HEAD", "OPTIONS"];

interface Paused {
  requestId: string;
  frameId: string;
  request: { method: string; url: string; postData?: string; postDataEntries?: { bytes?: string }[] };
}

/** The body's bytes as the browser gives them, a file's included. */
function bodyOf(request: Paused["request"]): Buffer | null {
  if (request.postDataEntries !== undefined) {
    return Buffer.concat(request.postDataEntries.map((entry) => Buffer.from(entry.bytes ?? "", "base64")));
  }
  return request.postData === undefined ? null : Buffer.from(request.postData);
}

/**
 * A read goes on to the resolver, which knows no name off the list, except on the hosts of the narrow rules. Anything
 * that can carry a body is judged here.
 */
async function judge(session: CDPSession, hosts: Hosts, upload: UploadWindow, lift: Lift, paused: Paused): Promise<void> {
  const { requestId, frameId, request } = paused;
  const { method, url } = request;
  const read = READS.includes(method) && !isRestricted(hosts, url);
  if (read || requestAllowed(hosts, method, url) || upload.permits("browser", method, url, bodyOf(request), frameId)) {
    await session.send("Fetch.continueRequest", { requestId });
  } else if (lift.taken && lift.permits(method, url)) {
    // Counted before it goes, so that a send is never missed.
    lift.left();
    await session.send("Fetch.continueRequest", { requestId });
  } else {
    if (lift.taken) lift.refused(method, url);
    await session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
  }
}

/**
 * A new window waits for every debugger that asked it to before it loads or runs anything. The worker's own page has no
 * opener and is let go. One that a page opened is never let go: it stays empty until the browser is killed. One that a
 * CAPTCHA frame opened is closed, so that the frame that asked for it carries on. Once the user has taken over, any new
 * window is closed while still held, so that a link does not freeze the form (docs/adr/0065-take-over.md).
 */
async function hold(session: CDPSession, hosts: Hosts, lift: Lift, sessionId: string, target: Opened): Promise<void> {
  if (target.openerId === undefined) {
    await session.send("Target.detachFromTarget", { sessionId });
    return;
  }
  if (lift.taken) {
    await session.send("Target.closeTarget", { targetId: target.targetId });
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
export async function gate(browser: Browser, hosts: Hosts, upload: UploadWindow, lift: Lift): Promise<CDPSession> {
  const session = await browser.newBrowserCDPSession();
  session.on("Fetch.requestPaused", (paused) => {
    const { requestId } = paused;
    // What cannot be answered as it should be is not sent on.
    void judge(session, hosts, upload, lift, paused).catch(() =>
      session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => undefined),
    );
  });
  session.on("Target.attachedToTarget", ({ sessionId, targetInfo }) => {
    // A window that cannot be dealt with stays held.
    void hold(session, hosts, lift, sessionId, targetInfo).catch(() => undefined);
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
