// Late menu options, a menu that never shows them, and a text plan on a combobox. Every page is made by hand and every
// value is invented: no test opens an employer's page.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { FAST, fixtures, page, startWorker, until } from "./support.mjs";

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

/** A menu as react-select draws one. `delay` is how long after the first click the options appear. */
const menu = (id, label, options, { delay = 0, portal = false, attrs = "" } = {}) => `<div class="field"><label for="${id}">${label}</label>
  <div class="control"><div class="value"><span class="single"></span><input id="${id}" role="combobox" aria-expanded="false" autocomplete="off" ${attrs}></div></div></div>
  <script>(() => {
    const input = document.getElementById("${id}");
    const texts = ${JSON.stringify(options)};
    const delay = ${delay};
    const portal = ${portal};
    let list = null;
    let first = 0;
    let timer = null;
    const shut = () => { clearTimeout(timer); timer = null; list?.remove(); list = null; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-controls"); };
    const draw = () => {
      if (list) return;
      list = document.createElement("div");
      list.id = "list-${id}"; list.setAttribute("role", "listbox");
      for (const text of texts) {
        const option = document.createElement("div");
        option.setAttribute("role", "option"); option.textContent = text;
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => { input.closest(".control").querySelector(".single").textContent = text; shut(); });
        list.append(option);
      }
      (portal ? document.body : input.closest(".control")).append(list);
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
  })();</script>`;

const search = `<div class="field"><label for="candidate-location">Location (City)*</label>
  <div class="control"><div class="value"><span class="single"></span><input id="candidate-location" role="combobox" autocomplete="off"></div></div></div>
  <script>(() => {
    const input = document.getElementById("candidate-location");
    let list = null;
    input.addEventListener("input", () => {
      list?.remove();
      if (input.value.length < 3) return;
      list = document.createElement("div"); list.id = "places"; list.setAttribute("role", "listbox");
      const option = document.createElement("div");
      option.setAttribute("role", "option"); option.textContent = "Chicago, Illinois, United States";
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => { input.closest(".control").querySelector(".single").textContent = option.textContent; input.value = ""; list.remove(); });
      list.append(option);
      input.closest(".control").append(list); input.setAttribute("aria-controls", "places");
    });
  })();</script>`;

const read = async (id) =>
  until(async () => {
    const now = await run.report(id);
    return now.formVersion >= 1 || now.state === "ended" ? now : null;
  }, `reading ${id}`);

const by = (report, domId) => report.fields.find((field) => field.domId === domId);

async function send(id, report, values) {
  const planned = Object.entries(values).map(([domId, value]) => ({ key: by(report, domId).key, ...value }));
  const left = report.fields
    .filter((field) => field.status === "waiting" && !planned.some((value) => value.key === field.key))
    .map((field) => ({ key: field.key, note: "question" }));
  const answer = await run.call("PUT", `/fills/${id}/plan`, { formVersion: report.formVersion, values: planned, left });
  assert.equal(answer.status, 204, JSON.stringify(answer.body));
}

const text = (value) => ({ value, compare: "exact" });
const shown = (id, domId) =>
  run.page(id).evaluate((of) => document.getElementById(of).closest(".control").querySelector(".single").textContent, domId);

const contact = `<label for="first_name">First Name*</label><input id="first_name">
  <label for="email">Email*</label><input id="email" type="email">`;

describe("a menu read and a combobox text plan", () => {
  it("reads options that arrive after the first menu wait, on a second open of the same wait", async () => {
    const delay = FAST.menuWait + 200;
    const fields = `${contact}${menu("heard", "How did you hear?*", ["Careers site", "Friend"], { delay })}`;
    const id = await run.start(site.address("late_menu", page("", fields)));
    try {
      const report = await read(id);
      assert.deepEqual(by(report, "heard").options, ["Careers site", "Friend"]);
      await send(id, report, { first_name: text("Zoe"), email: text("zoe@example.com"), heard: { choose: ["Careers site"] } });
      const done = await run.reaches(id, "done");
      assert.equal(by(done, "heard").status, "filled");
      assert.equal(await shown(id, "heard"), "Careers site");
    } finally {
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    }
  });

  it("reads a late portal list named by aria-controls", async () => {
    const delay = FAST.menuWait + 200;
    const fields = `${contact}${menu("heard", "How did you hear?*", ["Careers site"], { delay, portal: true })}`;
    const id = await run.start(site.address("late_portal", page("", fields)));
    try {
      const report = await read(id);
      assert.deepEqual(by(report, "heard").options, ["Careers site"]);
      await send(id, report, { first_name: text("Zoe"), email: text("zoe@example.com"), heard: { choose: ["Careers site"] } });
      const done = await run.reaches(id, "done");
      assert.equal(by(done, "heard").status, "filled");
    } finally {
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    }
  });

  it("leaves a menu that never shows options empty, and does not fill it from a text plan", async () => {
    const fields = `${contact}${menu("heard", "How did you hear?*", ["Careers site"], { delay: 60_000 })}`;
    const id = await run.start(site.address("empty_menu", page("", fields)));
    try {
      const report = await read(id);
      assert.deepEqual(by(report, "heard").options, []);
      await send(id, report, { first_name: text("Zoe"), email: text("zoe@example.com"), heard: text("Careers site") });
      const done = await run.reaches(id, "done");
      assert.notEqual(by(done, "heard").status, "filled");
      assert.equal(await shown(id, "heard"), "");
      assert.equal(await run.page(id).evaluate(() => document.getElementById("heard").value), "");
    } finally {
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    }
  });

  it("leaves an unread ordinary menu for the person when no plan fills it", async () => {
    const fields = `${contact}${menu("heard", "How did you hear?*", ["Careers site"], { delay: 60_000 })}`;
    const id = await run.start(site.address("left_menu", page("", fields)));
    try {
      const report = await read(id);
      assert.deepEqual(by(report, "heard").options, []);
      await send(id, report, { first_name: text("Zoe"), email: text("zoe@example.com") });
      const done = await run.reaches(id, "done");
      assert.equal(by(done, "heard").status, "left_for_you");
      assert.equal(await shown(id, "heard"), "");
    } finally {
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    }
  });

  it("refuses a text plan on a combobox and leaves the chosen option unchanged", async () => {
    const fields = `${contact}${menu("heard", "How did you hear?*", ["Careers site", "Friend"])}`;
    const id = await run.start(site.address("text_combo", page("", fields)));
    try {
      const report = await read(id);
      assert.deepEqual(by(report, "heard").options, ["Careers site", "Friend"]);
      await send(id, report, { first_name: text("Zoe"), email: text("zoe@example.com"), heard: text("Chicago") });
      const done = await run.reaches(id, "done");
      assert.notEqual(by(done, "heard").status, "filled");
      assert.equal(await shown(id, "heard"), "");
      assert.equal(await run.page(id).evaluate(() => document.getElementById("heard").value), "");
    } finally {
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    }
  });

  it("refuses a text plan on an aria-autocomplete box that has no combobox role", async () => {
    const fields = `${contact}<label for="heard">How did you hear?*</label>
      <div class="control"><div class="value"><span class="single"></span>
      <input id="heard" aria-autocomplete="list" autocomplete="off"></div></div>`;
    const id = await run.start(site.address("auto_combo", page("", fields)));
    try {
      const report = await read(id);
      assert.equal(by(report, "heard").control, "combobox");
      await send(id, report, { first_name: text("Zoe"), email: text("zoe@example.com"), heard: text("Chicago") });
      const done = await run.reaches(id, "done");
      assert.notEqual(by(done, "heard").status, "filled");
      assert.equal(await run.page(id).evaluate(() => document.getElementById("heard").value), "");
    } finally {
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    }
  });

  it("still types a text plan into a plain input", async () => {
    const fields = `${contact}<label for="why">Why us?</label><input id="why">`;
    const id = await run.start(site.address("plain_text", page("", fields)));
    try {
      const report = await read(id);
      await send(id, report, { first_name: text("Zoe"), email: text("zoe@example.com"), why: text("I like the work.") });
      const done = await run.reaches(id, "done");
      assert.equal(by(done, "why").status, "filled");
      assert.equal(await run.page(id).evaluate(() => document.getElementById("why").value), "I like the work.");
    } finally {
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    }
  });

  it("still stores no options for a search box that shows none until a query is typed", async () => {
    const fields = `${contact}${search}`;
    const id = await run.start(site.address("search_empty", page("", fields)));
    try {
      const report = await read(id);
      assert.deepEqual(by(report, "candidate-location").options, []);
      await send(id, report, {
        first_name: text("Zoe"),
        email: text("zoe@example.com"),
        "candidate-location": { search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] } },
      });
      const done = await run.reaches(id, "done");
      assert.equal(by(done, "candidate-location").status, "filled");
      assert.equal(await shown(id, "candidate-location"), "Chicago, Illinois, United States");
    } finally {
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    }
  });

  it("still reads options only from aria-controls or aria-owns and role=option", () => {
    const source = readFileSync(new URL("../src/choose.ts", import.meta.url), "utf8");
    assert.match(source, /aria-controls/);
    assert.match(source, /aria-owns/);
    assert.match(source, /\[role=option\]/);
    assert.doesNotMatch(source, /querySelectorAll\("\[role=listbox\]/);
  });
});
