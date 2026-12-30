// Starts one Chromium with a profile folder of its own, on a screen of its own.

import { chromium } from "playwright-core";
import type { Browser, CDPSession } from "playwright-core";

import { startDisplay } from "./display.ts";
import { gate } from "./gate.ts";
import { Lift, resolverRules, UploadWindow } from "./hosts.ts";
import type { Hosts } from "./hosts.ts";

/** `headless` is for a machine with no X server; the worker itself always uses a virtual screen. */
export type Screen = "virtual" | "headless";

export interface Launched {
  browser: Browser;
  /** The browser's process, which leads a group of its own. */
  pid: number;
  close(): Promise<void>;
}

/** Playwright's own list at the pinned version. Chromium keeps only the last `--disable-features`, so ours repeats it. */
const PLAYWRIGHT_DISABLES = [
  "AvoidUnnecessaryBeforeUnloadCheckSync",
  "DestroyProfileOnBrowserClose",
  "HttpsUpgrades",
  "HttpsFirstBalancedModeAutoEnable",
  "LensOverlay",
  "MediaRouter",
  "PaintHolding",
  "SuppressFullscreenFromUnfocusedView",
  "ThirdPartyStoragePartitioning",
  "AvoidCorsURLLoaderRestartOnRedirect",
  "TcpPortRandomizationWin",
  "OptimizationHints",
  "NetworkTimeServiceQuerying",
  "AimEnabled",
  "PreconnectToSearch",
  "msForceBrowserSignIn",
  "msEdgeUpdateLaunchServicesPreferredVersion",
];

/** Every `ws:` and `wss:` address goes to a proxy that is not there, from a page, a frame or any kind of worker. */
const NO_SOCKETS = `function FindProxyForURL(url) { return /^wss?:/.test(url) ? "PROXY 127.0.0.1:9" : "DIRECT"; }`;

/**
 * What the request check never sees is switched off in the browser itself (docs/adr/0062-live-filling.md), so no window
 * the page makes can bring it back.
 */
export const SWITCHES: readonly string[] = [
  `--proxy-pac-url=data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(NO_SOCKETS).toString("base64")}`,
  // Deferred fetches, a second kind of socket, and workers that outlive or serve more than one page.
  // The last opens a window of the browser's own. The page is not sandboxed, so nothing in the page stops it.
  "--disable-blink-features=FetchLaterAPI,WebSocketStream,SharedWorker,BackgroundFetch,PushMessaging,DocumentPictureInPictureAPI",
  `--disable-features=${[
    ...PLAYWRIGHT_DISABLES,
    // A sandboxed frame in a process of its own gets neither the page's script nor the request check.
    "IsolateSandboxedIframes",
    // Reports that the browser posts by itself.
    "Reporting",
    "NetworkErrorLogging",
    "DocumentReporting",
    // Pages that run before anyone opens them, and a sign-in that posts by itself.
    "Prerender2",
    "FedCm",
    // A payment's own window, which the browser opens. The page is not sandboxed, so nothing in the page stops it.
    "WebPayments",
  ].join(",")}`,
];

/**
 * Ends the browser and every process it started, with none of them running another instruction. A browser that is asked
 * to close takes its checks off while the page's script still runs, and lets go the requests it was holding. All of them
 * are stopped before any is killed, so that none can act on the loss of another.
 */
function kill(pid: number): void {
  for (const signal of ["SIGSTOP", "SIGKILL"] as const) {
    try {
      process.kill(-pid, signal);
    } catch {
      // Every process of the browser has already gone.
    }
  }
}

/** The browser's own process, which Playwright starts as the leader of a process group. */
async function processOf(session: CDPSession): Promise<number> {
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  const pid = processInfo.find((process) => process.type === "browser")?.id;
  // Zero and one would aim the signal at the worker's own group, or at every process.
  if (pid === undefined || pid <= 1) throw new Error("the browser's process is not known");
  return pid;
}

export async function launch(
  hosts: Hosts,
  screen: Screen,
  extraArgs: readonly string[] = [],
  upload: UploadWindow = new UploadWindow(hosts),
  lift: Lift = new Lift(hosts),
): Promise<Launched> {
  const display = screen === "virtual" ? await startDisplay() : null;
  try {
    const browser = await chromium.launch({
      headless: display === null,
      // The container has no user namespaces for Chromium's sandbox, so the container is the wall around the page
      // (docs/adr/0062-live-filling.md).
      chromiumSandbox: false,
      args: [
        `--host-resolver-rules=${resolverRules(hosts)}`,
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        ...SWITCHES,
        ...extraArgs,
      ],
      // The browser gets no variable of the worker's, so the token is not in it.
      env: { PATH: "/usr/bin:/bin", HOME: "/tmp", ...(display === null ? {} : { DISPLAY: display.name }) },
      timeout: 30_000,
      // Playwright would answer a signal by asking the browser to close. The worker handles them and kills it.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
    let pid: number;
    try {
      pid = await processOf(await gate(browser, hosts, upload, lift));
    } catch (error) {
      await browser.close();
      throw error;
    }
    return {
      browser,
      pid,
      close: async () => {
        try {
          kill(pid);
          // The browser is gone. This only lets Playwright remove the profile folder.
          await browser.close();
        } finally {
          display?.stop();
        }
      },
    };
  } catch (error) {
    display?.stop();
    throw error;
  }
}
