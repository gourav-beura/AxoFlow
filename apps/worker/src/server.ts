// The worker's HTTP API (docs/adr/0062-live-filling.md): the backend calls it, and it calls nothing. Every request
// needs the token. No answer and no log line holds a value or the token.

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import type { Setup } from "./fill.ts";
import { Fills } from "./fills.ts";
import { isFormAddress } from "./hosts.ts";
import type { Health } from "./walls.ts";
import type { Action, Compare, EndReason, Note, Plan } from "./types.ts";

const VERSION = "1";
const BODY_LIMIT = 1024 * 1024;

export interface Options {
  token: string;
  setup: Setup;
  /** Checks both walls and that the browser starts. */
  check: () => Promise<Health>;
  checkEvery?: number;
}

export interface Worker {
  server: Server;
  fills: Fills;
  /** Runs the check now. */
  check(): Promise<void>;
  close(): Promise<void>;
}

const ACTIONS: readonly Action[] = ["pause", "continue", "carry_on", "stop"];
const REASONS: readonly EndReason[] = ["stopped", "job_changed", "parked", "time_limit", "finished"];
const NOTES: readonly Note[] = ["choice", "file", "question", "not_in_profile", "name_unclear", "has_other_text"];
const COMPARES: readonly Compare[] = ["exact", "digits"];

/** An object with exactly these members, or null. */
function members(value: unknown, names: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length === names.length && names.every((name) => keys.includes(name)) ? record : null;
}

const oneOf = <T extends string>(value: unknown, list: readonly T[]): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);

export function parsePlan(body: unknown): Plan | null {
  const plan = members(body, ["formVersion", "values", "left"]);
  if (plan === null || !Number.isInteger(plan["formVersion"])) return null;
  const { values, left } = plan;
  if (!Array.isArray(values) || !Array.isArray(left)) return null;
  const parsed: Plan = { formVersion: plan["formVersion"] as number, values: [], left: [] };
  for (const entry of values) {
    const value = members(entry, ["key", "value", "compare"]);
    if (value === null) return null;
    const { key, value: text, compare } = value;
    if (typeof key !== "string" || typeof text !== "string" || !oneOf(compare, COMPARES)) return null;
    parsed.values.push({ key, value: text, compare });
  }
  for (const entry of left) {
    const field = members(entry, ["key", "note"]);
    if (field === null) return null;
    const { key, note } = field;
    if (typeof key !== "string" || !oneOf(note, NOTES)) return null;
    parsed.left.push({ key, note });
  }
  return parsed;
}

async function body(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += part.byteLength;
    if (size > BODY_LIMIT) return undefined;
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

const COMMON = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function send(response: ServerResponse, status: number, value?: unknown): void {
  if (value === undefined) {
    response.writeHead(status, COMMON).end();
    return;
  }
  response.writeHead(status, { ...COMMON, "Content-Type": "application/json" }).end(JSON.stringify(value));
}

const fail = (response: ServerResponse, status: number, error: string) => {
  send(response, status, { error });
};

const hash = (text: string) => createHash("sha256").update(text).digest();

export function createWorker(options: Options): Worker {
  if (options.token.length < 32) throw new Error("the worker token must be at least 32 characters");
  const expected = hash(`Bearer ${options.token}`);
  const fills = new Fills(options.setup);
  // Until the first check passes, nothing is filled.
  let health: Health = { browser: "", problem: "walls" };
  let checked = false;
  const check = async () => {
    health = await options.check();
    checked = true;
    if (health.problem !== null) console.error(`worker: not ready: ${health.problem}`);
  };
  const timer = setInterval(() => void check(), options.checkEvery ?? 600_000);

  const route = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const given = request.headers["authorization"];
    if (!timingSafeEqual(hash(typeof given === "string" ? given : ""), expected)) {
      fail(response, 401, "unauthorized");
      return;
    }
    const url = new URL(request.url ?? "/", "http://worker");
    const method = request.method ?? "GET";
    const parts = url.pathname.split("/").slice(1);
    if (method === "GET" && url.pathname === "/health") {
      send(response, 200, {
        version: VERSION,
        browser: health.browser,
        ready: health.problem === null,
        problem: health.problem,
      });
      return;
    }
    if (parts[0] !== "fills") {
      fail(response, 404, "not_found");
      return;
    }
    if (parts.length === 1) {
      if (method === "GET") {
        send(response, 200, { ids: fills.open() });
        return;
      }
      if (method !== "POST") {
        fail(response, 404, "not_found");
        return;
      }
      const sent = members(await body(request), ["url"]);
      const address = sent?.["url"];
      if (typeof address !== "string") fail(response, 400, "invalid");
      else if (!checked || health.problem !== null) fail(response, 503, "not_ready");
      else if (!isFormAddress(options.setup.hosts, address)) fail(response, 422, "address");
      else {
        const fill = fills.start(address);
        if (fill === null) fail(response, 409, "busy");
        else send(response, 201, { id: fill.id });
      }
      return;
    }
    const fill = fills.get(parts[1] ?? "");
    const action = parts[2];
    if (fill === undefined || parts.length > 3) {
      fail(response, 404, "not_found");
      return;
    }
    if (action === undefined && method === "GET") {
      send(response, 200, fill.report());
    } else if (action === undefined && method === "DELETE") {
      const reason = members(await body(request), ["reason"])?.["reason"];
      if (!oneOf(reason, REASONS)) {
        fail(response, 400, "invalid");
        return;
      }
      // `finished` only closes the browser of a fill that is done.
      if (reason !== "finished") await fill.end(reason);
      else if (fill.report().state === "done") await fill.end("stopped");
      send(response, 204);
    } else if (action === "plan" && method === "PUT") {
      const plan = parsePlan(await body(request));
      if (plan === null) {
        fail(response, 400, "invalid");
        return;
      }
      const refused = fill.plan(plan);
      if (refused === null) send(response, 204);
      else fail(response, 409, refused);
    } else if (action === "control" && method === "POST") {
      const wanted = members(await body(request), ["action"])?.["action"];
      if (!oneOf(wanted, ACTIONS)) fail(response, 400, "invalid");
      else if (!fill.control(wanted)) fail(response, 409, "state");
      else send(response, 200, fill.report());
    } else if (action === "frame" && method === "GET") {
      const after = url.searchParams.get("after") ?? "0";
      if (!/^\d{1,15}$/.test(after)) {
        fail(response, 400, "invalid");
        return;
      }
      const picture = await fill.frame(Number(after));
      if (picture === null) {
        send(response, 204);
        return;
      }
      response
        .writeHead(200, { ...COMMON, "Content-Type": "image/jpeg", "AxoFlow-Frame": String(picture.number) })
        .end(picture.jpeg);
    } else {
      fail(response, 404, "not_found");
    }
  };

  const server = createServer((request, response) => {
    route(request, response).catch(() => {
      if (!response.headersSent) fail(response, 500, "internal");
    });
  });
  return {
    server,
    fills,
    check,
    close: async () => {
      clearInterval(timer);
      await fills.stopAll();
      server.closeAllConnections();
      server.close();
    },
  };
}
