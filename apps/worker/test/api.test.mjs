// The HTTP API: the token, strict bodies, and the samples the Rust client reads too. No browser starts here.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { same, oneLine } from "../src/fill.ts";
import { parsePlan } from "../src/server.ts";
import { startWorker } from "./support.mjs";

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
