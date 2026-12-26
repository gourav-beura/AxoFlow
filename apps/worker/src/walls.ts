// The two walls around the page, checked at start and every ten minutes: the browser resolves no name off the list, and
// the container's network reaches neither its gateway nor the server's tailnet address.

import { connect } from "node:net";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";

import { launch } from "./browser.ts";
import type { Screen } from "./browser.ts";
import type { Hosts } from "./hosts.ts";

export type Problem = "browser" | "walls" | null;

export interface Health {
  browser: string;
  problem: Problem;
}

/**
 * The browser's wall, tried on this machine's own name: it is not on the list, and resolves without any traffic when
 * the rules are off.
 */
export async function browserWall(hosts: Hosts, screen: Screen, name: string = hostname()): Promise<Health> {
  // A name of digits alone, as a container's can be, is read as an address. `localhost` is off the list too.
  const tried = /^\d+$/.test(name) ? "localhost" : name;
  let launched;
  try {
    launched = await launch(hosts, screen);
  } catch {
    return { browser: "", problem: "browser" };
  }
  try {
    const version = launched.browser.version();
    const page = await launched.browser.newPage();
    try {
      await page.goto(`http://${tried}/`, { timeout: 10_000 });
    } catch (error) {
      const unresolved = error instanceof Error && error.message.includes("ERR_NAME_NOT_RESOLVED");
      return { browser: version, problem: unresolved ? null : "walls" };
    }
    return { browser: version, problem: "walls" };
  } catch {
    return { browser: "", problem: "browser" };
  } finally {
    await launched.close().catch(() => undefined);
  }
}

/** Whether a connection is stopped on the way. A refusal means the packet arrived, so the wall is missing. */
export function dropped(host: string, port: number, limit = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const answer = (blocked: boolean) => {
      socket.destroy();
      resolve(blocked);
    };
    socket.setTimeout(limit);
    socket.on("connect", () => {
      answer(false);
    });
    socket.on("timeout", () => {
      answer(true);
    });
    socket.on("error", (error) => {
      answer(error.code !== "ECONNREFUSED" && error.code !== "ECONNRESET");
    });
  });
}

/** The default gateway from Linux's route table, or null. */
export function gatewayIn(table: string): string | null {
  for (const line of table.split("\n").slice(1)) {
    const [, destination, gateway] = line.split(/\s+/);
    if (destination !== "00000000" || gateway === undefined || !/^[0-9A-F]{8}$/i.test(gateway)) continue;
    const bytes = [6, 4, 2, 0].map((at) => Number.parseInt(gateway.slice(at, at + 2), 16));
    return bytes.join(".");
  }
  return null;
}

/** The network's wall: the gateway and the server's tailnet address must both be out of reach. */
export async function networkWall(tailnetAddress: string | undefined): Promise<boolean> {
  const table = await readFile("/proc/net/route", "utf8").catch(() => "");
  const gateway = gatewayIn(table);
  if (gateway === null || tailnetAddress === undefined || tailnetAddress === "") return false;
  const results = await Promise.all([dropped(gateway, 22), dropped(tailnetAddress, 443)]);
  return results.every(Boolean);
}
