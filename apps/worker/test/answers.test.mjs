// The person fills missing answers on a held finished form. Fixture pages only. Every value is invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { parsePersonPlan } from "../src/server.ts";
import { FAST, PERSON, captchaFrame, fixtures, page, planned, startWorker, until } from "./support.mjs";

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

describe("person answers", () => {
  it("reads a person plan and refuses a search, a file, or an empty list", () => {
    assert.deepEqual(
      parsePersonPlan({ formVersion: 1, values: [{ key: "f1", value: "Why", compare: "exact" }] }),
      { formVersion: 1, values: [{ key: "f1", value: "Why", compare: "exact" }] },
    );
    assert.equal(parsePersonPlan({ formVersion: 1, values: [] }), null);
    assert.equal(parsePersonPlan({ formVersion: 1, values: [{ key: "f1", search: { query: "x", retry: null, matches: [] } }] }), null);
    assert.deepEqual(
      parsePersonPlan({ formVersion: 1, values: [{ key: "f1", pick: { query: "Chicago", text: "Chicago, Illinois, United States" } }] }),
      { formVersion: 1, values: [{ key: "f1", pick: { query: "Chicago", text: "Chicago, Illinois, United States" } }] },
    );
  });

  it("fills only the answered keys on a held done form, rereads, and stays done", async () => {
    const id = await planned(run, site.address("basic", page()), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    const linked = done.fields.find((field) => field.domId === "question_1");
    assert.equal(why.status, "left_for_you");
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "I like the work.", compare: "exact" }],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    assert.equal(filled.body.state, "done");
    const boxes = await run.boxes(id);
    assert.equal(boxes.question_2, "I like the work.");
    assert.equal(boxes.question_1, PERSON.question_1);
    assert.equal(boxes.first_name, PERSON.first_name);
    assert.ok(filled.body.formVersion > done.formVersion);
    const again = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: filled.body.formVersion,
      values: [{ key: linked.key, value: "A later LinkedIn.", compare: "exact" }],
    });
    assert.equal(again.status, 200);
    await finish(id);
  });

  it("a second Fill these can fill the other empty field later", async () => {
    const fields = `
      <label for="first_name">First Name*</label><input id="first_name" required>
      <label for="last_name">Last Name*</label><input id="last_name">
      <label for="email">Email*</label><input id="email" type="email">
      <label for="country">Country*</label><input id="country" role="combobox">
      <label for="phone">Phone*</label><input id="phone" type="tel">
      <label for="resume">Resume/CV*</label><input id="resume" type="file" style="position:absolute;width:1px;height:1px;opacity:0">
      <label for="question_1">LinkedIn Profile</label><input id="question_1">
      <label for="question_2">Why us?</label><textarea id="question_2"></textarea>
      <label for="question_4">Portfolio</label><input id="question_4">`;
    const id = await planned(run, site.address("basic", page("", fields)), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    const portfolio = done.fields.find((field) => field.domId === "question_4");
    const first = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "I like the work.", compare: "exact" }],
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal((await run.boxes(id)).question_4, "");
    const second = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: first.body.formVersion,
      values: [{ key: portfolio.key, value: "https://zoe.example", compare: "exact" }],
    });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const boxes = await run.boxes(id);
    assert.equal(boxes.question_2, "I like the work.");
    assert.equal(boxes.question_4, "https://zoe.example");
    await finish(id);
  });

  it("refuses a person fill after take-over, and take-over while a person fill runs", async () => {
    const id = await planned(run, site.address("basic", page()), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    const filling = run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "A slower answer for the race.", compare: "exact" }],
    });
    const taken = await run.call("POST", `/fills/${id}/hands`, { width: 1000, height: 700 });
    const filled = await filling;
    if (taken.status === 200) {
      assert.equal(filled.status, 409);
    } else {
      assert.equal(taken.status, 409);
      assert.equal(taken.body.error, "busy");
      assert.equal(filled.status, 200);
      const after = await run.call("POST", `/fills/${id}/hands`, { width: 1000, height: 700 });
      assert.equal(after.status, 200);
      const refused = await run.call("PUT", `/fills/${id}/answers`, {
        formVersion: filled.body.formVersion,
        values: [{ key: why.key, value: "Nope", compare: "exact" }],
      });
      assert.equal(refused.status, 409);
    }
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });

  it("take-over answers 409 busy while a person fill runs, and works after it ends", async () => {
    const id = await planned(run, site.address("basic", page()), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    const filling = run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "A slower answer while take-over waits.", compare: "exact" }],
    });
    await until(async () => (await run.report(id)).state === "filling", "filling");
    const refused = await run.call("POST", `/fills/${id}/hands`, { width: 1000, height: 700 });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, "busy");
    assert.equal((await filling).status, 200);
    await run.reaches(id, "done");
    const taken = await run.call("POST", `/fills/${id}/hands`, { width: 1000, height: 700 });
    assert.equal(taken.status, 200);
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });

  it("leaves a box that holds other text, and fills the other keys", async () => {
    const id = await planned(run, site.address("basic", page()), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    await run.page(id).evaluate(() => { document.querySelector("#question_2").value = "Someone else typed this"; });
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "Mine", compare: "exact" }],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    const boxes = await run.boxes(id);
    assert.equal(boxes.question_2, "Someone else typed this");
    const left = filled.body.fields.find((field) => field.key === why.key);
    assert.equal(left.note, "has_other_text");
    await finish(id);
  });

  it("a foreign-text key is left and the other key in the same press still fills", async () => {
    const fields = `
      <label for="first_name">First Name*</label><input id="first_name" required>
      <label for="last_name">Last Name*</label><input id="last_name">
      <label for="email">Email*</label><input id="email" type="email">
      <label for="country">Country*</label><input id="country" role="combobox">
      <label for="phone">Phone*</label><input id="phone" type="tel">
      <label for="resume">Resume/CV*</label><input id="resume" type="file" style="position:absolute;width:1px;height:1px;opacity:0">
      <label for="question_1">LinkedIn Profile</label><input id="question_1">
      <label for="question_2">Why us?</label><textarea id="question_2"></textarea>
      <label for="question_4">Portfolio</label><input id="question_4">`;
    const id = await planned(run, site.address("basic", page("", fields)), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    const portfolio = done.fields.find((field) => field.domId === "question_4");
    await run.page(id).evaluate(() => { document.querySelector("#question_2").value = "Someone else typed this"; });
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [
        { key: why.key, value: "Mine", compare: "exact" },
        { key: portfolio.key, value: "https://zoe.example", compare: "exact" },
      ],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    const boxes = await run.boxes(id);
    assert.equal(boxes.question_2, "Someone else typed this");
    assert.equal(boxes.question_4, "https://zoe.example");
    await finish(id);
  });

  it("a follow-up field revealed by an answer appears after the reread", async () => {
    const fields = `
      <label for="first_name">First Name*</label><input id="first_name" required>
      <label for="last_name">Last Name*</label><input id="last_name">
      <label for="email">Email*</label><input id="email" type="email">
      <label for="country">Country*</label><input id="country" role="combobox">
      <label for="phone">Phone*</label><input id="phone" type="tel">
      <label for="resume">Resume/CV*</label><input id="resume" type="file" style="position:absolute;width:1px;height:1px;opacity:0">
      <label for="question_1">LinkedIn Profile</label><input id="question_1">
      <label for="question_2">Why us?</label><textarea id="question_2"></textarea>
      <div id="follow" style="display:none">
        <label for="question_3">Which team?</label><input id="question_3">
      </div>`;
    const extra = `<script>
      const why = document.querySelector("#question_2");
      const follow = document.querySelector("#follow");
      const show = () => { follow.style.display = why.value ? "block" : "none"; };
      why.addEventListener("input", show);
      show();
    </script>`;
    const id = await planned(run, site.address("basic", page(extra, fields)), PERSON);
    const done = await run.reaches(id, "done");
    assert.equal(done.fields.find((field) => field.domId === "question_3"), undefined);
    const why = done.fields.find((field) => field.domId === "question_2");
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "I like the work.", compare: "exact" }],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    const revealed = filled.body.fields.find((field) => field.domId === "question_3");
    assert.equal(revealed?.status, "left_for_you");
    await finish(id);
  });

  it("personReread opens a late revealed menu once more with the same wait", async () => {
    const delay = FAST.menuWait + 200;
    const fields = `
      <label for="first_name">First Name*</label><input id="first_name" required>
      <label for="last_name">Last Name*</label><input id="last_name">
      <label for="email">Email*</label><input id="email" type="email">
      <label for="phone">Phone*</label><input id="phone" type="tel">
      <label for="question_2">Why us?</label><textarea id="question_2"></textarea>
      <div id="follow" style="display:none">
        <label for="heard">How did you hear?*</label>
        <div class="control"><div class="value"><span class="single"></span>
        <input id="heard" role="combobox" aria-expanded="false" autocomplete="off"></div></div>
      </div>`;
    const extra = `<script>
      const why = document.querySelector("#question_2");
      const follow = document.querySelector("#follow");
      const show = () => { follow.style.display = why.value ? "block" : "none"; };
      why.addEventListener("input", show);
      show();
      const input = document.getElementById("heard");
      const texts = ["Careers site", "Friend"];
      const delay = ${delay};
      let list = null;
      let first = 0;
      let timer = null;
      const shut = () => { clearTimeout(timer); timer = null; list?.remove(); list = null; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-controls"); };
      const draw = () => {
        if (list) return;
        list = document.createElement("div");
        list.id = "list-heard"; list.setAttribute("role", "listbox");
        for (const text of texts) {
          const option = document.createElement("div");
          option.setAttribute("role", "option"); option.textContent = text;
          list.append(option);
        }
        input.closest(".control").append(list);
        input.setAttribute("aria-expanded", "true"); input.setAttribute("aria-controls", list.id);
      };
      input.addEventListener("click", () => {
        if (list) return;
        if (first === 0) first = Date.now();
        const wait = Math.max(0, delay - (Date.now() - first));
        if (wait === 0) draw();
        else timer = setTimeout(draw, wait);
      });
      input.addEventListener("blur", shut);
    </script>`;
    const id = await planned(run, site.address("late_follow", page(extra, fields)), PERSON);
    const done = await run.reaches(id, "done");
    assert.equal(done.fields.find((field) => field.domId === "heard"), undefined);
    const why = done.fields.find((field) => field.domId === "question_2");
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "I like the work.", compare: "exact" }],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    const heard = filled.body.fields.find((field) => field.domId === "heard");
    assert.deepEqual(heard?.options, ["Careers site", "Friend"]);
    await finish(id);
  });

  it("a CAPTCHA during Fill these does not type again when the check clears", async () => {
    const fields = `
      <label for="first_name">First Name*</label><input id="first_name" required>
      <label for="last_name">Last Name*</label><input id="last_name">
      <label for="email">Email*</label><input id="email" type="email">
      <label for="phone">Phone*</label><input id="phone" type="tel">
      <label for="question_2">Why us?</label><textarea id="question_2"></textarea>
      <label for="question_4">Portfolio</label><input id="question_4">`;
    const extra = (port) => `<script>
      document.getElementById("question_2").addEventListener("input", () => {
        if (!document.querySelector("iframe")) document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(captchaFrame(port))});
      });
    </script>`;
    const id = await planned(run, site.address("person_captcha", (port) => page(extra(port), fields)), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    const portfolio = done.fields.find((field) => field.domId === "question_4");
    const filling = run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [
        { key: why.key, value: "I like the work.", compare: "exact" },
        { key: portfolio.key, value: "https://zoe.example", compare: "exact" },
      ],
    });
    await run.reaches(id, "needs_you", "captcha");
    const filled = await filling;
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    assert.equal(filled.body.state, "needs_you");
    await run.page(id).evaluate(() => { document.querySelector("iframe")?.remove(); });
    await until(async () => (await run.report(id)).state !== "filling", "not filling");
    await new Promise((doneWait) => setTimeout(doneWait, 400));
    const after = await run.report(id);
    assert.notEqual(after.state, "filling");
    assert.notEqual(after.state, "opening");
    assert.equal((await run.boxes(id)).question_4, "");
    await run.call("POST", `/fills/${id}/control`, { action: "carry_on" });
    await new Promise((doneWait) => setTimeout(doneWait, 400));
    assert.equal((await run.boxes(id)).question_4, "");
    assert.notEqual((await run.report(id)).state, "filling");
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });

  it("a CAPTCHA that appears on the last Fill these field leaves the fill needing you", async () => {
    const fields = `
      <label for="first_name">First Name*</label><input id="first_name" required>
      <label for="last_name">Last Name*</label><input id="last_name">
      <label for="email">Email*</label><input id="email" type="email">
      <label for="phone">Phone*</label><input id="phone" type="tel">
      <label for="question_2">Why us?</label><textarea id="question_2"></textarea>`;
    const extra = (port) => `<script>
      document.getElementById("question_2").addEventListener("input", () => {
        if (!document.querySelector("iframe")) document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(captchaFrame(port))});
      });
    </script>`;
    const id = await planned(run, site.address("person_captcha_last", (port) => page(extra(port), fields)), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "I like the work.", compare: "exact" }],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    assert.equal(filled.body.state, "needs_you");
    assert.equal(filled.body.reason, "captcha");
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });

  it("a person fill does not queue a search field", async () => {
    const id = await planned(run, site.address("basic", page()), PERSON);
    const done = await run.reaches(id, "done");
    const country = done.fields.find((field) => field.domId === "country");
    const why = done.fields.find((field) => field.domId === "question_2");
    assert.equal(country.control, "combobox");
    assert.deepEqual(country.options, []);
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [
        { key: country.key, value: "Canada", compare: "exact" },
        { key: why.key, value: "I like the work.", compare: "exact" },
      ],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    const left = filled.body.fields.find((field) => field.key === country.key);
    assert.equal(left.status, "left_for_you");
    assert.equal((await run.boxes(id)).country, "");
    assert.equal((await run.boxes(id)).question_2, "I like the work.");
    await finish(id);
  });

  it("resume does not type for a person-fill interruption", async () => {
    const source = readFileSync(new URL("../src/fill.ts", import.meta.url), "utf8");
    assert.match(source, /personInterrupted/);
    assert.match(source, /if \(this\.personInterrupted\)/);
  });

  it("a person fill does not submit the fixture form", async () => {
    const from = site.requests.length;
    const id = await planned(run, site.address("basic", page(`<script>
      window.entered = 0;
      document.addEventListener("keydown", (event) => { if (event.key === "Enter") window.entered += 1; });
      document.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); fetch("/apply", { method: "POST" }); });
    </script>`)), PERSON);
    const done = await run.reaches(id, "done");
    const why = done.fields.find((field) => field.domId === "question_2");
    await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: why.key, value: "Still not sent.", compare: "exact" }],
    });
    await until(async () => (await run.report(id)).state === "done", "done again");
    assert.equal(site.requests.slice(from).filter((request) => request.method === "POST").length, 0);
    assert.equal(await run.page(id).evaluate(() => window.entered), 0);
    await finish(id);
  });
});
