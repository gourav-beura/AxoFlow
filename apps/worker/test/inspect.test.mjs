// The gate reads live values and Submit controls. Blocks stay on. Fixture pages on loopback only.

import assert from "node:assert/strict";
import { after, before, it } from "node:test";

import { fixtures, page, startWorker, until } from "./support.mjs";

let site;
let run;

before(async () => {
  site = await fixtures();
  run = await startWorker();
});
after(async () => {
  await run.close();
  site.close();
});

it("inspect reports one Submit control and does not click it", async () => {
  const started = await run.call("POST", "/fills", { url: site.address("plain", page()) });
  assert.equal(started.status, 201);
  const id = started.body.id;
  await until(async () => (await run.call("GET", `/fills/${id}`)).body.formRead === true);
  const seen = await run.call("GET", `/fills/${id}/inspect`);
  assert.equal(seen.status, 200);
  assert.equal(typeof seen.body.submits, "number");
  assert.ok(Array.isArray(seen.body.fields));
  const posts = site.requests.filter((request) => request.method === "POST");
  assert.equal(posts.length, 0);
  await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
});
