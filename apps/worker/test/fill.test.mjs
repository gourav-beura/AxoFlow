// Filling a form: what is typed, what is left, waiting for the page, and several at once.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { PERSON, fixtures, page, planned, planFor, startWorker, statusOf, until } from "./support.mjs";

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

const finish = async (id) => {
  await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
};

describe("filling", () => {
  it("ac1: types the planned values, leaves the rest, and keeps the last picture", async () => {
    const id = await planned(run, site.address("basic", page()));
    const report = await run.reaches(id, "done");
    const boxes = await run.boxes(id);
    for (const [box, value] of Object.entries(PERSON)) assert.equal(boxes[box], value, box);
    assert.equal(boxes.country, "");
    assert.equal(boxes.trap, "");
    const listed = Object.fromEntries(report.fields.map((field) => [field.domId, [field.status, field.note, field.kind]]));
    assert.deepEqual(listed.country, ["left_for_you", "choice", "choice"]);
    assert.deepEqual(listed.resume, ["left_for_you", "file", "file"]);
    assert.deepEqual(listed.question_2, ["left_for_you", "question", "long_text"]);
    assert.equal(listed.trap, undefined, "a hidden box is not a field");
    assert.equal(listed.first_name[0], "filled");
    assert.ok(!JSON.stringify(report).includes(PERSON.email), "a report holds no value");

    await finish(id);
    await until(async () => (await run.call("GET", "/fills")).body.ids.length === 0, "the browser to close");
    const picture = await run.call("GET", `/fills/${id}/frame?after=0`);
    assert.equal(picture.status, 200);
    assert.deepEqual([...picture.body.slice(0, 2)], [0xff, 0xd8], "a JPEG");
    assert.equal((await run.call("GET", `/fills/${id}/frame?after=${picture.frame}`)).status, 204);
    assert.equal((await run.report(id)).state, "done");
  });

  it("ac3: types nothing while the page is still changing the form", async () => {
    // The page's code changes the field list every 100 ms for a second and a half, and is then ready.
    const extra = `<script>addEventListener("input", () => { if (!window.ready) window.early = true; }, true);
    addEventListener("load", () => {
      const label = document.querySelector('label[for="question_2"]');
      let turns = 0;
      const timer = setInterval(() => {
        label.textContent = "Why us? " + ++turns;
        if (turns === 15) { clearInterval(timer); window.ready = true; }
      }, 100);
    });</script>`;
    const id = await planned(run, site.address("changing", page(extra)));
    await run.reaches(id, "done");
    assert.equal(await run.page(id).evaluate(() => window.early === true), false);
    await finish(id);
  });

  it("ac3: page code that starts 3 seconds after load, at the real pace, and types again into a box that lost its text", async () => {
    const extra = `<script>addEventListener("load", () => setTimeout(() => {
      const old = document.getElementById("email");
      const fresh = old.cloneNode();
      fresh.value = "";
      old.replaceWith(fresh);
      window.replaced = true;
    }, 3000));
    let emptied = false;
    document.getElementById("first_name").addEventListener("blur", (event) => {
      if (!emptied) { emptied = true; setTimeout(() => { event.target.value = ""; }, 100); }
    });
    document.getElementById("phone").addEventListener("input", (event) => {
      const d = event.target.value.replace(/\\D/g, "");
      if (d.length === 10) event.target.value = "(" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6);
    });</script>`;
    const real = await startWorker({ timings: { typeDelay: 40, readBack: 300, settle: 1000, settleLimit: 15_000 } });
    let report;
    let boxes;
    try {
      const id = await planned(real, site.address("late", page(extra)));
      report = await real.reaches(id, "done");
      boxes = await real.boxes(id);
      assert.equal(await real.page(id).evaluate(() => window.replaced), true, "the page's code ran before done");
    } finally {
      await real.close();
    }
    assert.equal(boxes.first_name, PERSON.first_name);
    assert.equal(boxes.email, PERSON.email);
    assert.equal(boxes.phone, "(555) 010-0199");
    assert.equal(statusOf(report, "phone"), "filled");
  });

  it("ac3: different digits could not be filled; text already there is left as it is", async () => {
    const extra = `<script>document.getElementById("phone").addEventListener("input", (event) => {
      if (event.target.value.length > 9) event.target.value = "0000000000";
    });
    document.getElementById("email").value = "zoe@example.com";
    document.getElementById("last_name").value = "Someone";</script>`;
    const id = await planned(run, site.address("digits", page(extra)));
    const report = await run.reaches(id, "done");
    assert.equal(statusOf(report, "phone"), "could_not_fill");
    assert.equal(statusOf(report, "email"), "already_there");
    assert.equal(statusOf(report, "last_name"), "left_for_you");
    assert.equal(report.fields.find((field) => field.domId === "last_name").note, "has_other_text");
    assert.equal((await run.boxes(id)).last_name, "Someone");
    await finish(id);
  });

  it("refuses a plan for another reading and a second plan", async () => {
    const id = await run.start(site.address("basic", page()));
    const report = await until(async () => {
      const now = await run.report(id);
      return now.formVersion > 0 ? now : null;
    });
    const plan = planFor(report);
    assert.deepEqual((await run.call("PUT", `/fills/${id}/plan`, { ...plan, formVersion: 9 })).body, { error: "form_changed" });
    assert.equal((await run.call("PUT", `/fills/${id}/plan`, plan)).status, 204);
    assert.deepEqual((await run.call("PUT", `/fills/${id}/plan`, plan)).body, { error: "already_planned" });
    await run.reaches(id, "done");
    await finish(id);
  });

  it("lists 200 fields and says there are more", async () => {
    const many = Array.from({ length: 205 }, (_, at) => `<label>Box ${at}<input id="b${at}"></label>`).join("");
    const id = await run.start(site.address("many", page("", `<label>Email<input id="email"></label>${many}`)));
    const report = await until(async () => {
      const now = await run.report(id);
      return now.formVersion > 0 ? now : null;
    });
    assert.equal(report.fields.length, 201);
    assert.match(report.fields[200].label, /There are more fields/);
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });

  it("ac6: pause finishes the field, continue fills the rest, and a button out of its state is refused", async () => {
    const slow = await startWorker({ timings: { typeDelay: 60 } });
    try {
      const id = await planned(slow, site.address("basic", page()));
      const control = (action) => slow.call("POST", `/fills/${id}/control`, { action });
      assert.equal((await control("continue")).status, 409);
      assert.equal((await control("carry_on")).status, 409);
      await until(async () => statusOf(await slow.report(id), "first_name") === "typing");
      assert.equal((await control("pause")).body.state, "pausing");
      assert.equal((await control("pause")).status, 409);
      await slow.reaches(id, "paused");
      const held = await slow.boxes(id);
      assert.equal(held.first_name, PERSON.first_name);
      assert.equal(held.email, "");
      await new Promise((done) => setTimeout(done, 500));
      assert.deepEqual(await slow.boxes(id), held, "nothing types while paused");
      assert.equal((await control("continue")).status, 200);
      await slow.reaches(id, "done");
      assert.equal((await slow.boxes(id)).email, PERSON.email);
      for (const action of ["pause", "continue", "carry_on", "stop"]) {
        assert.equal((await control(action)).status, 409, action);
      }
    } finally {
      await slow.close();
    }
  });

  it("a pause pressed while the form is checked holds the fill paused, and nothing more is typed", async () => {
    // A held plan reads the form again after the last field. Pause lands in the settle wait before that reading.
    const slow = await startWorker({ timings: { typeDelay: 60, settle: 800 } });
    try {
      const id = await slow.start(site.address("basic", page()));
      const report = await until(async () => {
        const now = await slow.report(id);
        return now.formVersion > 0 ? now : null;
      });
      const plan = { ...planFor(report), hold: true };
      assert.equal((await slow.call("PUT", `/fills/${id}/plan`, plan)).status, 204);
      await until(async () => {
        const boxes = await slow.boxes(id);
        return Object.entries(PERSON).every(([box, value]) => boxes[box] === value);
      });
      await new Promise((done) => setTimeout(done, 300));
      const pressed = await slow.call("POST", `/fills/${id}/control`, { action: "pause" });
      assert.equal(pressed.body.state, "pausing", JSON.stringify(pressed));
      await slow.reaches(id, "paused");
      const held = await slow.boxes(id);
      await new Promise((done) => setTimeout(done, 1500));
      assert.equal((await slow.report(id)).state, "paused", "the check does not move a paused fill to filled");
      assert.deepEqual(await slow.boxes(id), held);
    } finally {
      await slow.close();
    }
  });

  it("ac2: five fill at once, each with its own values, and a hung, crashed or checked one harms no other", async () => {
    const people = [0, 1, 2].map((n) => ({ ...PERSON, first_name: `Person${n}`, email: `p${n}@example.com` }));
    const good = [];
    for (const person of people) good.push(await planned(run, site.address("basic", page()), person));
    // Hang only after the worker has read the form. A hang 50 ms after load stops that read, and the fill ends
    // not_open before this test can stop it. The page stays answering until that reading, then this test hangs it.
    const hung = await run.start(site.address("hung", page()));
    await until(async () => {
      const now = await run.report(hung);
      if (now.state === "ended") throw new Error(`hung fill ended ${now.reason} before the form was read`);
      return now.formVersion > 0 ? now : null;
    }, "the hung form");
    await Promise.race([
      run.page(hung).evaluate(() => {
        for (;;);
      }),
      new Promise((done) => setTimeout(done, 200)),
    ]);
    const crashed = await planned(run, site.address("basic", page()));
    assert.deepEqual((await run.call("POST", "/fills", { url: site.address("basic", page()) })).body, { error: "busy" });
    const session = await run.page(crashed).context().newCDPSession(run.page(crashed));
    session.send("Page.crash").catch(() => undefined);
    for (const [n, id] of good.entries()) {
      await run.reaches(id, "done");
      const boxes = await run.boxes(id);
      assert.equal(boxes.first_name, `Person${n}`);
      assert.equal(boxes.email, `p${n}@example.com`);
    }
    await run.reaches(crashed, "ended", "browser_crashed");
    await run.call("DELETE", `/fills/${hung}`, { reason: "stopped" });
    await run.reaches(hung, "ended", "stopped");
    for (const id of good) await finish(id);
    await until(async () => (await run.call("GET", "/fills")).body.ids.length === 0, "the browsers to close");
  });

  it("ac11: each reason given ends the fill and closes its browser, and ending twice is no error", async () => {
    for (const reason of ["stopped", "job_changed", "parked", "time_limit"]) {
      const id = await run.start(site.address("unknown", "<!doctype html><title>Hm</title>Nothing here"));
      await run.reaches(id, "needs_you", "unknown_page");
      assert.equal((await run.call("DELETE", `/fills/${id}`, { reason })).status, 204);
      await run.reaches(id, "ended", reason);
      assert.equal((await run.call("DELETE", `/fills/${id}`, { reason })).status, 204);
      assert.ok(!(await run.call("GET", "/fills")).body.ids.includes(id));
      assert.equal((await run.call("GET", `/fills/${id}/frame?after=0`)).status, 200, "the last picture stays");
    }
  });
});
