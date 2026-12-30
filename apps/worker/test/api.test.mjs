// The HTTP API: the token, strict bodies, and the samples the Rust client reads too. No browser starts here.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { same, oneLine } from "../src/fill.ts";
import { parsePersonPlan, parsePlan } from "../src/server.ts";
import { PERSON, TOKEN, fixtures, page, planFor, startWorker, until } from "./support.mjs";

/** The command line and environment of every process this one started, and theirs: the browsers and their screens. */
function children() {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number));
  const ours = new Set([process.pid]);
  for (let size = 0; size !== ours.size; ) {
    size = ours.size;
    for (const [pid, parent] of rows) if (ours.has(parent)) ours.add(pid);
  }
  ours.delete(process.pid);
  return [...ours].flatMap((pid) => {
    try {
      if (existsSync("/proc/self/cmdline")) {
        return ["cmdline", "environ"].map((part) => readFileSync(`/proc/${pid}/${part}`, "utf8").replaceAll("\0", " "));
      }
      // macOS: `-E` adds the environment.
      return [execFileSync("ps", ["-E", "-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" })];
    } catch {
      // The process has ended, `ps` above included.
      return [];
    }
  });
}

const sample = (name) => JSON.parse(readFileSync(new URL(`../samples/${name}.json`, import.meta.url), "utf8"));

let run;
before(async () => {
  run = await startWorker();
});
after(() => run.close());

describe("the worker API", () => {
  it("answers no request without the token, and the token is at least 32 characters", async () => {
    assert.equal((await run.call("GET", "/health", undefined, "wrong")).status, 401);
    const { createWorker } = await import("../src/server.ts");
    assert.throws(() => createWorker({ token: "short" }));
  });

  it("opens only a form host, and refuses unknown members and unknown words", async () => {
    const start = (body) => run.call("POST", "/fills", body);
    const elsewhere = await start(sample("request-start"));
    assert.deepEqual([elsewhere.status, elsewhere.body], [422, { error: "address" }]);
    assert.equal((await start({ url: "http://form.test/x", extra: 1 })).status, 400);
    assert.equal((await run.call("GET", "/fills/none")).status, 404);
    assert.deepEqual((await run.call("GET", "/fills")).body, { ids: [] });
  });

  it("reads the plan sample and nothing looser", () => {
    assert.deepEqual(parsePlan(sample("request-plan")), sample("request-plan"));
    assert.equal(parsePlan({ ...sample("request-plan"), more: true }), null);
    assert.equal(parsePlan({ formVersion: 1, values: [{ key: "f1", value: "a", compare: "loose" }], left: [] }), null);
    assert.equal(parsePlan({ formVersion: 1, values: [], left: [{ key: "f1", note: "because" }] }), null);
  });

  it("answers health in the sample's shape", async () => {
    assert.deepEqual(Object.keys((await run.call("GET", "/health")).body), Object.keys(sample("health")));
  });

  it("compares a phone by its digits and drops line breaks", () => {
    const phone = { key: "p", value: "+1 555 010 0199", compare: "digits" };
    assert.ok(same(phone, "(555) 010-0199"));
    assert.ok(!same(phone, "010-019"));
    assert.ok(!same(phone, "(555) 010-0198"));
    assert.equal(oneLine("a\r\nb\tc d"), "abc d");
  });
});

describe("the person's details stay private", () => {
  it("ac15: no log line, error answer or process argument holds a value, a CAPTCHA response or the token", async () => {
    const site = await fixtures();
    const logged = [];
    const kept = {};
    for (const name of ["log", "info", "warn", "error", "debug"]) {
      kept[name] = console[name];
      console[name] = (...parts) => logged.push(parts.map((part) => String(part?.stack ?? part)).join(" "));
    }
    const writes = { stdout: process.stdout.write, stderr: process.stderr.write };
    process.stderr.write = (chunk, ...rest) => (logged.push(String(chunk)), writes.stderr.call(process.stderr, chunk, ...rest));
    const own = await startWorker();
    const errors = [];
    const answered = async (...request) => {
      const answer = await own.call(...request);
      assert.ok(answer.status >= 400, `${request[0]} ${request[1]}: ${answer.status}`);
      errors.push(JSON.stringify(answer.body));
    };
    const response = "solved-response-token";
    try {
      const body = `<textarea name="g-recaptcha-response" style="display:none">${response}</textarea>`;
      const id = await own.start(site.address("private", page(body)));
      const report = await until(async () => {
        const now = await own.report(id);
        return now.formVersion > 0 ? now : null;
      });
      const plan = planFor(report);
      // Refused requests that carry the values.
      await answered("PUT", `/fills/${id}/plan`, { ...plan, formVersion: 9 });
      await answered("PUT", `/fills/${id}/plan`, { ...plan, more: PERSON.email });
      await answered("POST", "/fills", { url: `http://elsewhere.test/?email=${PERSON.email}` });
      assert.equal((await own.call("PUT", `/fills/${id}/plan`, plan)).status, 204);
      await answered("PUT", `/fills/${id}/plan`, plan);
      await own.reaches(id, "done");
      await answered("POST", `/fills/${id}/control`, { action: "pause" });
      await answered("POST", `/fills/${id}/control`, { action: PERSON.email });
      await answered("GET", `/fills/${PERSON.phone}`);
      await answered("GET", "/fills", undefined, "wrong");
      const running = children();
      assert.ok(running.some((line) => line.includes("--host-resolver-rules")), "the browser's arguments were read");
      const secrets = [...Object.values(PERSON), response, TOKEN];
      for (const secret of secrets) {
        for (const [where, lines] of Object.entries({ log: logged, "error answer": errors, process: running })) {
          assert.ok(!lines.some((line) => line.includes(secret)), `${where} holds ${secret.slice(0, 4)}`);
        }
      }
    } finally {
      await own.close();
      site.close();
      for (const name of Object.keys(kept)) console[name] = kept[name];
      process.stderr.write = writes.stderr;
    }
  });
});
