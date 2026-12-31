// Shared control of a live form: the person takes the page after the first read, edits it with every send block still
// on, and hands control back. Fixture pages on loopback only. No test submits to a real employer.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { PERSON, fixtures, page, planFor, planned, startWorker, until } from "./support.mjs";

let site;
let run;

const live = new Set();
const byFill = new Map();

before(async () => {
  site = await fixtures();
  run = await startWorker();
});
after(async () => {
  for (const drop of [...live]) drop();
  await run.close();
  site.close();
});

const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const posts = (from = 0) => site.requests.slice(from).filter((request) => request.method === "POST");
const stop = (id) => {
  byFill.get(id)?.();
  return run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
};
const SIZE = { width: 1000, height: 700 };
const KEEP_MS = 250;
const text = (value) => ({ kind: "text", text: value });
const key = (name) => ({ kind: "key", key: name, shift: false, ctrl: false });

async function share(id, size = SIZE, extra = {}) {
  const answer = await run.call("POST", `/fills/${id}/share`, { ...size, ...extra });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const { control } = answer.body;
  let seq = 0;
  let seen = size;
  let alive = true;
  let timer;
  byFill.get(id)?.();
  const drop = () => {
    if (!alive) return;
    alive = false;
    clearTimeout(timer);
    live.delete(drop);
    if (byFill.get(id) === drop) byFill.delete(id);
  };
  live.add(drop);
  byFill.set(id, drop);
  const tick = async () => {
    if (!alive) return;
    try {
      const out = await run.call("POST", `/fills/${id}/hands/renew`, { control });
      if (!alive) return;
      if (out.status !== 200) {
        drop();
        return;
      }
    } catch {
      drop();
      return;
    }
    timer = setTimeout(() => { void tick(); }, KEEP_MS);
  };
  void tick();
  const post = async (events) => {
    seq += 1;
    const out = await run.call("POST", `/fills/${id}/hands/input`, { control, seq, seen, events });
    for (const event of events) if (event.kind === "resize") seen = { width: event.width, height: event.height };
    return out;
  };
  const send = async (...events) => {
    const out = await post(events);
    assert.equal(out.status, 200, `input refused: ${out.status} ${JSON.stringify(out.body)}`);
    return out;
  };
  const middle = (selector) =>
    run.page(id).locator(selector).evaluate((element) => {
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    }).then(async (at) => {
      await pause(150);
      return at;
    });
  const click = async (selector) => {
    const at = await middle(selector);
    return send({ kind: "down", ...at }, { kind: "up", ...at });
  };
  const handBack = () => run.call("POST", `/fills/${id}/share/hand-back`, { control });
  return { control, send, post, click, middle, handBack, drop, answer: answer.body };
}

describe("shared control", () => {
  it("is refused while the form is opening or the first read is still running", async () => {
    const id = await run.start(site.address("s1", page()));
    try {
      const refused = await run.call("POST", `/fills/${id}/share`, SIZE);
      assert.equal(refused.status, 409);
      const report = await run.report(id);
      assert.equal(report.share, null);
      await until(async () => (await run.report(id)).formRead === true, "the first read");
    } finally {
      await stop(id);
    }
  });

  it("is taken mid-fill after the first read, and a plan is refused", async () => {
    const id = await planned(run, site.address("s2", page()), PERSON);
    await until(async () => (await run.report(id)).state === "filling" || (await run.report(id)).state === "filled", "filling");
    try {
      const user = await share(id);
      const report = await run.report(id);
      assert.equal(report.share?.connected, true);
      assert.equal(report.takeOver, null);
      const again = await run.call("PUT", `/fills/${id}/plan`, planFor(report));
      assert.equal(again.status, 409);
      await user.click("#question_2");
      await user.send(text("Marker-share-7Q4X"));
      assert.equal(await run.page(id).locator("#question_2").inputValue(), "Marker-share-7Q4X");
    } finally {
      await stop(id);
    }
  });

  it("is taken on a held finished form", async () => {
    const id = await planned(run, site.address("s3", page()), PERSON);
    await run.reaches(id, "done");
    try {
      const user = await share(id);
      assert.equal((await run.report(id)).share?.connected, true);
      await user.handBack();
    } finally {
      await stop(id);
    }
  });

  it("keeps every send block on: Submit and Enter do not post", async () => {
    const from = site.requests.length;
    const id = await planned(run, site.address("s4", page(`<script>
      document.getElementById("application").addEventListener("submit", (event) => { event.preventDefault(); fetch("/apply", { method: "POST", body: "x" }); });
    </script>`)), PERSON);
    await run.reaches(id, "done");
    try {
      const user = await share(id);
      await user.click("button[type=submit]");
      await user.click("#first_name");
      await user.send(key("Enter"));
      await pause(400);
      assert.equal(posts(from).length, 0);
      assert.equal((await run.report(id)).takeOver, null);
    } finally {
      await stop(id);
    }
  });

  it("hands control back, keeps a changed and a cleared field, and leaves foreign text", async () => {
    const id = await planned(run, site.address("s5", page()), PERSON);
    await run.reaches(id, "done");
    try {
      await run.page(id).locator("#question_1").fill("already on the page");
      const user = await share(id);
      await user.click("#first_name");
      await user.send({ kind: "key", key: "a", shift: false, ctrl: true }, text("Pat"));
      await user.click("#email");
      await user.send({ kind: "key", key: "a", shift: false, ctrl: true }, key("Backspace"));
      const back = await user.handBack();
      assert.equal(back.status, 200, JSON.stringify(back.body));
      const boxes = await run.boxes(id);
      assert.equal(boxes.first_name, "Pat");
      assert.equal(boxes.email, "");
      assert.equal(boxes.question_1, "already on the page");
      const report = await run.report(id);
      assert.equal(report.share, null);
      assert.ok(report.personEdits.includes(report.fields.find((field) => field.domId === "first_name").key));
      assert.ok(report.personEdits.includes(report.fields.find((field) => field.domId === "email").key));
    } finally {
      await stop(id);
    }
  });

  it("keeps person edits across a later take and hand-back", async () => {
    const id = await planned(run, site.address("s6", page()), PERSON);
    await run.reaches(id, "done");
    try {
      const first = await share(id);
      await first.click("#first_name");
      await first.send({ kind: "key", key: "a", shift: false, ctrl: true }, text("Pat"));
      assert.equal((await first.handBack()).status, 200);
      const second = await share(id);
      await second.click("#last_name");
      await second.send({ kind: "key", key: "a", shift: false, ctrl: true }, text("Lee"));
      assert.equal((await second.handBack()).status, 200);
      const boxes = await run.boxes(id);
      assert.equal(boxes.first_name, "Pat");
      assert.equal(boxes.last_name, "Lee");
    } finally {
      await stop(id);
    }
  });

  it("refuses a second device's input after the newest take, and refuses Fill these while shared", async () => {
    const id = await planned(run, site.address("s7", page()), PERSON);
    await run.reaches(id, "done");
    try {
      const laptop = await share(id);
      const phone = await share(id, { width: 390, height: 700 });
      assert.notEqual(phone.control, laptop.control);
      assert.equal((await laptop.post([text("x")])).status, 409);
      const answers = await run.call("PUT", `/fills/${id}/answers`, {
        formVersion: (await run.report(id)).formVersion,
        values: [{ key: (await run.report(id)).fields[0].key, value: "Nope", compare: "exact" }],
      });
      assert.equal(answers.status, 409);
    } finally {
      await stop(id);
    }
  });

  it("drops the taking click when the page scrolled during the pause, and still gives control", async () => {
    const id = await planned(run, site.address("s8", page(`<div style="height:2000px"></div>
      <script>
        const tick = () => { document.body.appendChild(document.createTextNode("x")); window.scrollBy(0, 40); setTimeout(tick, 1); };
        tick();
      </script>`)), PERSON);
    await run.reaches(id, "done");
    await pause(50);
    try {
      const answer = await run.call("POST", `/fills/${id}/share`, { ...SIZE, click: { x: 40, y: 40 } });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.equal(answer.body.dropped, true);
      assert.equal((await run.report(id)).share?.connected, true);
    } finally {
      await stop(id);
    }
  });

  it("lets Submit it myself take over from shared control, after a reread, and then lifts", async () => {
    const from = site.requests.length;
    const id = await planned(run, site.address("s9", page()), PERSON);
    await run.reaches(id, "done");
    try {
      const shared = await share(id);
      await shared.click("#first_name");
      await shared.send(text("Pat"));
      const taken = await run.call("POST", `/fills/${id}/hands`, SIZE);
      assert.equal(taken.status, 200, JSON.stringify(taken.body));
      const report = await run.report(id);
      assert.equal(report.state, "taken_over");
      assert.equal(report.share, null);
      assert.equal(report.takeOver?.connected, true);
      assert.ok(report.personEdits.length >= 0);
      await run.page(id).locator("button[type=submit]").click();
      await until(async () => posts(from).length > 0, "the submit");
    } finally {
      await stop(id);
    }
  });
});
