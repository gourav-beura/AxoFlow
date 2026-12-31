// The agent's one Submit click (docs/adr/0079-delegated-submit-click.md), against a local fixture server.
// Blocks stay on until Ask holds the form and submit is called. No test opens an employer's page.

import assert from "node:assert/strict";
import { after, before, it } from "node:test";

import { FORM_HOSTS, captchaFrame, fixtures, page, planned, startWorker, until } from "./support.mjs";

let site;
let run;

before(async () => {
  site = await fixtures();
  run = await startWorker({ hosts: { ...FORM_HOSTS, send: ["form.test"] } });
});
after(async () => {
  await run.close();
  site.close();
});

const posts = (from = 0) => site.requests.slice(from).filter((request) => request.method === "POST");
const stop = (id) => run.call("DELETE", `/fills/${id}`, { reason: "stopped" });

async function held(name, body) {
  const id = await planned(run, site.address(name, body));
  await run.reaches(id, "done");
  const hold = await run.call("POST", `/fills/${id}/ask-hold`, {});
  assert.equal(hold.status, 204);
  return id;
}

it("does not click Submit until Ask holds the form", async () => {
  const id = await planned(run, site.address("s1", page()));
  await run.reaches(id, "done");
  const from = site.requests.length;
  const refused = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(refused.status, 409);
  assert.equal(posts(from).length, 0);
  await stop(id);
});

it("clicks Submit once and the fixture receives one post", async () => {
  const id = await held("s2", page());
  const from = site.requests.length;
  const answer = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body.clicked, true);
  await until(async () => posts(from).length === 1, "the post");
  assert.equal(posts(from).length, 1);
  const again = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(again.status, 409);
  assert.equal(posts(from).length, 1);
  await stop(id);
});

it("does not click a second time when the page does not change", async () => {
  const stuck = page().replace('action="/apply"', 'action="/apply" onsubmit="return false"');
  const id = await held("s3", stuck);
  const from = site.requests.length;
  const answer = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(posts(from).length, 0);
  const again = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(again.status, 409);
  assert.equal(posts(from).length, 0);
  await stop(id);
});

it("ends the click lift and puts the blocks back", async () => {
  const id = await held("s4", page());
  const answer = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  await new Promise((done) => setTimeout(done, 2500));
  const from = site.requests.length;
  await run.page(id).evaluate(() => {
    const form = document.querySelector("form");
    form?.requestSubmit();
  }).catch(() => undefined);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(posts(from).length, 0);
  await stop(id);
});

it("keeps the browser open for a code and does not click again", async () => {
  const coded = page().replace('action="/apply"', 'action="/code"');
  const id = await held("s5", coded);
  const from = site.requests.length;
  const answer = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body.clicked, true);
  const report = await run.report(id);
  assert.notEqual(report.state, "ended");
  const again = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(again.status, 409);
  const hands = await run.call("POST", `/fills/${id}/finish-hands`, { width: 1000, height: 700 });
  assert.equal(hands.status, 200, JSON.stringify(hands.body));
  await stop(id);
  void from;
});

it("keeps the browser open when a CAPTCHA appears after the click", async () => {
  const challenged = page().replace('action="/apply"', 'action="/captcha"');
  const id = await held("s6", challenged);
  const answer = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const report = await run.report(id);
  assert.notEqual(report.state, "ended");
  const again = await run.call("POST", `/fills/${id}/submit`, {});
  assert.equal(again.status, 409);
  await stop(id);
});
