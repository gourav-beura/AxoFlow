// The worker's HTTP API (docs/adr/0062-live-filling.md): the backend calls it, and it calls nothing. Every request
// needs the token. No answer and no log line holds a value or the token.

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import type { Fill, Setup } from "./fill.ts";
import { Fills } from "./fills.ts";
import { Hands, parseBatch, parseFile, parseSize } from "./hands.ts";
import { clickSubmit } from "./submit.ts";
import { isFormAddress } from "./hosts.ts";
import type { Health } from "./walls.ts";
import type { Action, Compare, EndReason, Note, PersonPlan, Plan, Value } from "./types.ts";

const VERSION = "1";
const BODY_LIMIT = 1024 * 1024;
/** A plan carries the résumé file, of at most 5 MB, as base64. */
const PLAN_LIMIT = 8 * 1024 * 1024;
/** A batch of the user's input. */
const INPUT_LIMIT = 128 * 1024;
/** The person's missing answers: several long texts, and no file. */
const PERSON_LIMIT = 256 * 1024;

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

const ACTIONS: readonly Action[] = ["pause", "continue", "carry_on", "stop", "finish"];
const REASONS: readonly EndReason[] = ["stopped", "job_changed", "parked", "time_limit", "finished"];
const NOTES: readonly Note[] = [
  "choice",
  "file",
  "question",
  "not_in_profile",
  "name_unclear",
  "has_other_text",
  "no_match",
  "several_matches",
  "no_result_in_time",
  "school",
  "school_several",
  "not_needed",
];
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

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** One value of a plan, of exactly one of the four shapes, or null. */
function parseValue(entry: unknown): Value | null {
  const text = members(entry, ["key", "value", "compare"]);
  if (text !== null) {
    const { key, value, compare } = text;
    return typeof key === "string" && typeof value === "string" && oneOf(compare, COMPARES)
      ? { key, value, compare }
      : null;
  }
  const chosen = members(entry, ["key", "choose"]);
  if (chosen !== null) {
    const { key, choose } = chosen;
    return typeof key === "string" && strings(choose) && choose.length > 0 ? { key, choose } : null;
  }
  const searched = members(entry, ["key", "search"]);
  if (searched !== null) {
    const search = members(searched["search"], ["query", "retry", "matches"]);
    if (search === null) return null;
    const { query, retry, matches } = search;
    const key = searched["key"];
    return typeof key === "string" &&
      typeof query === "string" &&
      (retry === null || typeof retry === "string") &&
      Array.isArray(matches) &&
      matches.every(strings)
      ? { key, search: { query, retry, matches } }
      : null;
  }
  const exact = members(entry, ["key", "exact"]);
  if (exact !== null) {
    const whole = members(exact["exact"], ["query", "name"]);
    if (whole === null) return null;
    const { query, name } = whole;
    const key = exact["key"];
    return typeof key === "string" && typeof query === "string" && typeof name === "string"
      ? { key, exact: { query, name } }
      : null;
  }
  const picked = members(entry, ["key", "pick"]);
  if (picked !== null) {
    const pick = members(picked["pick"], ["query", "text"]);
    if (pick === null) return null;
    const { query, text } = pick;
    const key = picked["key"];
    return typeof key === "string" && typeof query === "string" && typeof text === "string" && query !== "" && text !== ""
      ? { key, pick: { query, text } }
      : null;
  }
  const attached = members(entry, ["key", "file"]);
  const file = members(attached?.["file"], ["name", "data"]);
  if (attached === null || file === null) return null;
  const { name, data } = file;
  const key = attached["key"];
  return typeof key === "string" && typeof name === "string" && typeof data === "string"
    ? { key, file: { name, data } }
    : null;
}

export function parsePlan(body: unknown): Plan | null {
  const plan =
    members(body, ["formVersion", "values", "left"]) ?? members(body, ["formVersion", "values", "left", "hold"]);
  if (plan === null || !Number.isInteger(plan["formVersion"])) return null;
  const { values, left, hold } = plan;
  if (!Array.isArray(values) || !Array.isArray(left) || (hold !== undefined && typeof hold !== "boolean")) return null;
  const parsed: Plan = { formVersion: plan["formVersion"] as number, values: [], left: [] };
  if (hold !== undefined) parsed.hold = hold;
  for (const entry of values) {
    const value = parseValue(entry);
    if (value === null || "pick" in value) return null;
    parsed.values.push(value);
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

/** The person's answers: text, choices or a search pick, never an agent search, a file, or an empty list. */
export function parsePersonPlan(body: unknown): PersonPlan | null {
  const plan = members(body, ["formVersion", "values"]);
  if (plan === null || !Number.isInteger(plan["formVersion"])) return null;
  const { values } = plan;
  if (!Array.isArray(values) || values.length === 0) return null;
  const parsed: PersonPlan = { formVersion: plan["formVersion"] as number, values: [] };
  for (const entry of values) {
    const value = parseValue(entry);
    if (value === null || "search" in value || "exact" in value || "file" in value) return null;
    parsed.values.push(value);
  }
  return parsed;
}

/** Show matches: one search field and the query to type. */
export function parseMatches(body: unknown): { formVersion: number; key: string; query: string } | null {
  const asked = members(body, ["formVersion", "key", "query"]);
  if (asked === null || !Number.isInteger(asked["formVersion"])) return null;
  const { key, query } = asked;
  return typeof key === "string" && typeof query === "string" && key !== "" && query !== ""
    ? { formVersion: asked["formVersion"] as number, key, query }
    : null;
}

async function body(request: IncomingMessage, limit = BODY_LIMIT): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += part.byteLength;
    if (size > limit) return undefined;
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
    if (fill === undefined || parts.length > (action === "hands" || action === "share" || action === "finish-hands" ? 4 : 3)) {
      fail(response, 404, "not_found");
      return;
    }
    if (action === "hands") {
      if (method !== "POST") fail(response, 404, "not_found");
      else await takeOver(request, response, fill, parts[3]);
      return;
    }
    if (action === "share") {
      if (method !== "POST") fail(response, 404, "not_found");
      else await shareControl(request, response, fill, parts[3]);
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
      const plan = parsePlan(await body(request, PLAN_LIMIT));
      if (plan === null) {
        fail(response, 400, "invalid");
        return;
      }
      const refused = fill.plan(plan);
      if (refused === null) send(response, 204);
      else fail(response, 409, refused);
    } else if (action === "answers" && method === "PUT") {
      const plan = parsePersonPlan(await body(request, PERSON_LIMIT));
      if (plan === null) {
        fail(response, 400, "invalid");
        return;
      }
      const refused = await fill.personFill(plan);
      if (refused === null) send(response, 200, fill.report());
      else fail(response, 409, refused);
    } else if (action === "matches" && method === "PUT") {
      const asked = parseMatches(await body(request, PERSON_LIMIT));
      if (asked === null) {
        fail(response, 400, "invalid");
        return;
      }
      const listed = await fill.personMatches(asked);
      if (listed === "form_changed" || listed === "busy") fail(response, 409, listed);
      else send(response, 200, listed);
    } else if (action === "control" && method === "POST") {
      const wanted = members(await body(request), ["action"])?.["action"];
      if (!oneOf(wanted, ACTIONS)) fail(response, 400, "invalid");
      else if (!fill.control(wanted)) fail(response, 409, "state");
      else send(response, 200, fill.report());
    } else if (action === "submit" && method === "POST") {
      if (!(await fill.beginAgentClick())) {
        fail(response, 409, "form_changed");
        return;
      }
      const outcome = await clickSubmit(fill);
      if (outcome.code || outcome.captcha) await fill.beginFinish();
      else if (outcome.provedUnsent) await fill.endAgentClick();
      send(response, 200, outcome);
    } else if (action === "finish-hands") {
      if (method !== "POST") fail(response, 404, "not_found");
      else await finishHands(request, response, fill, parts[3]);
    } else if (action === "inspect" && method === "GET") {
      const seen = await fill.inspect();
      if (seen === null) fail(response, 409, "form_changed");
      else send(response, 200, seen);
    } else if (action === "ask-hold" && method === "POST") {
      const held = await fill.holdAsk();
      if (!held) fail(response, 409, "form_changed");
      else send(response, 204);
    } else if (action === "ask-release" && method === "POST") {
      const restore = members(await body(request), ["restoreShare"])?.["restoreShare"];
      if (typeof restore !== "boolean") fail(response, 400, "invalid");
      else if (!(await fill.releaseAsk(restore))) fail(response, 409, "form_changed");
      else send(response, 204);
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

  const seats = new WeakMap<Fill, Hands>();
  /** Shared control: taking it and handing it back. Input still goes through `/hands`. Blocks stay on. */
  const shareControl = async (
    request: IncomingMessage,
    response: ServerResponse,
    fill: Fill,
    what: string | undefined,
  ): Promise<void> => {
    if (what === "hand-back") {
      const control = members(await body(request), ["control"])?.["control"];
      const hands = seats.get(fill);
      if (typeof control !== "string") fail(response, 400, "invalid");
      else if (hands?.holds(control) !== true) fail(response, 409, "control");
      else if (!(await fill.handBack())) fail(response, 409, "state");
      else send(response, 200, fill.report());
      return;
    }
    if (what !== undefined) {
      fail(response, 404, "not_found");
      return;
    }
    const sent = await body(request);
    const size = parseSize(
      sent !== null && typeof sent === "object" && !Array.isArray(sent)
        ? { width: (sent as { width?: unknown }).width, height: (sent as { height?: unknown }).height }
        : sent,
    );
    if (size === null) {
      fail(response, 400, "invalid");
      return;
    }
    const taken = await fill.share();
    if (taken === false) {
      fail(response, 409, fill.report().formRead ? "state" : "reading");
      return;
    }
    const hands = seats.get(fill) ?? new Hands(fill);
    seats.set(fill, hands);
    const claimed = await hands.claimShare(size);
    const click = sent !== null && typeof sent === "object" ? (sent as { click?: { x?: unknown; y?: unknown } }).click : undefined;
    let dropped = taken.dropped;
    if (
      !dropped &&
      click !== undefined &&
      typeof click.x === "number" &&
      typeof click.y === "number"
    ) {
      await hands.takingClick(click.x, click.y, size);
    } else if (click !== undefined) {
      dropped = true;
    }
    send(response, 200, { ...claimed, dropped });
  };
  /** Finish-by-hand after the agent's click: the same input door as take-over, without taking the form over. */
  const finishHands = async (
    request: IncomingMessage,
    response: ServerResponse,
    fill: Fill,
    what: string | undefined,
  ): Promise<void> => {
    if (what === undefined) {
      const size = parseSize(await body(request));
      if (size === null) {
        fail(response, 400, "invalid");
        return;
      }
      if (!(await fill.beginFinish())) {
        fail(response, 409, "state");
        return;
      }
      const hands = seats.get(fill) ?? new Hands(fill);
      seats.set(fill, hands);
      send(response, 200, await hands.claim(size));
      return;
    }
    const hands = seats.get(fill);
    const sent = await body(request, what === "file" ? PLAN_LIMIT : INPUT_LIMIT);
    if (what === "renew") {
      const control = members(sent, ["control"])?.["control"];
      if (typeof control !== "string") fail(response, 400, "invalid");
      else if (hands?.holds(control) !== true) fail(response, 409, "control");
      else {
        const state = await hands.renew();
        if (state === null) fail(response, 409, "state");
        else send(response, 200, state);
      }
      return;
    }
    const wanted = what === "input" ? parseBatch(sent) : what === "file" ? parseFile(sent) : undefined;
    if (wanted === undefined) fail(response, 404, "not_found");
    else if (wanted === null) fail(response, 400, "invalid");
    else if (hands?.holds(wanted.control) !== true) fail(response, 409, "control");
    else {
      const outcome = "events" in wanted ? await hands.input(wanted) : await hands.attach(wanted);
      if (typeof outcome === "string") fail(response, outcome === "kind" ? 422 : 409, outcome);
      else send(response, 200, outcome);
    }
  };

  /** The user's take-over: taking it, renewing it, their input and their file (docs/adr/0065-take-over.md). */
  const takeOver = async (
    request: IncomingMessage,
    response: ServerResponse,
    fill: Fill,
    what: string | undefined,
  ): Promise<void> => {
    if (what === undefined) {
      const size = parseSize(await body(request));
      if (size === null) {
        fail(response, 400, "invalid");
        return;
      }
      // A person fill leaves `done` and is filling. Take-over waits, and answers busy rather than state.
      // Shared control pauses the fill, so take-over from that mode is allowed.
      if (fill.report().state === "filling" && fill.report().share === null) {
        fail(response, 409, "busy");
        return;
      }
      if (!(await fill.takeOver())) {
        fail(response, 409, "state");
        return;
      }
      const hands = seats.get(fill) ?? new Hands(fill);
      seats.set(fill, hands);
      send(response, 200, await hands.claim(size));
      return;
    }
    const hands = seats.get(fill);
    const sent = await body(request, what === "file" ? PLAN_LIMIT : INPUT_LIMIT);
    if (what === "renew") {
      const control = members(sent, ["control"])?.["control"];
      if (typeof control !== "string") fail(response, 400, "invalid");
      else if (hands?.holds(control) !== true) fail(response, 409, "control");
      else {
        const state = await hands.renew();
        if (state === null) fail(response, 409, "state");
        else send(response, 200, state);
      }
      return;
    }
    const wanted = what === "input" ? parseBatch(sent) : what === "file" ? parseFile(sent) : undefined;
    if (wanted === undefined) fail(response, 404, "not_found");
    else if (wanted === null) fail(response, 400, "invalid");
    else if (hands?.holds(wanted.control) !== true) fail(response, 409, "control");
    else {
      const outcome = "events" in wanted ? await hands.input(wanted) : await hands.attach(wanted);
      if (typeof outcome === "string") fail(response, outcome === "kind" ? 422 : 409, outcome);
      else send(response, 200, outcome);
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
