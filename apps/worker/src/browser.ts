// Starts one Chromium with a profile folder of its own, on a screen of its own.

import { chromium } from "playwright-core";
import type { Browser } from "playwright-core";

import { startDisplay } from "./display.ts";
import { resolverRules } from "./hosts.ts";
import type { Hosts } from "./hosts.ts";

/** `headless` is for a machine with no X server; the worker itself always uses a virtual screen. */
export type Screen = "virtual" | "headless";

export interface Launched {
  browser: Browser;
  close(): Promise<void>;
}

export async function launch(hosts: Hosts, screen: Screen, extraArgs: readonly string[] = []): Promise<Launched> {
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
        ...extraArgs,
      ],
      // The browser gets no variable of the worker's, so the token is not in it.
      env: { PATH: "/usr/bin:/bin", HOME: "/tmp", ...(display === null ? {} : { DISPLAY: display.name }) },
      timeout: 30_000,
    });
    return {
      browser,
      close: async () => {
        try {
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
