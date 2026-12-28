// Filling a whole form: menus, choices, a search box, the file and its one upload, what may be clicked, and a review
// that sends fields back. Every page is made by hand to act like Greenhouse's controls, and every value is invented.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { FORM_HOSTS, fixtures, page, startWorker, until } from "./support.mjs";

let site;
let run;
before(async () => {
  site = await fixtures();
  run = await startWorker({ hosts: FORM_HOSTS });
});
after(async () => {
  await run.close();
  site.close();
});

/** A menu as react-select draws one: the list exists only while it is open, and the choice stands beside the input. */
const menu = (id, label, options, attrs = "") => `<div class="field"><label for="${id}">${label}</label>
  <div class="control"><div class="value"><span class="single"></span><input id="${id}" role="combobox" aria-expanded="false" autocomplete="off" ${attrs}></div></div></div>
  <script>(() => {
    const input = document.getElementById("${id}");
    const texts = ${JSON.stringify(options)};
    let list = null;
    const shut = () => { list?.remove(); list = null; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-controls"); };
    input.addEventListener("click", () => {
      if (list) return;
      list = document.createElement("div");
      list.id = "list-${id}"; list.setAttribute("role", "listbox");
      for (const text of texts) {
        const option = document.createElement("div");
        option.setAttribute("role", "option"); option.textContent = text;
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => { input.closest(".control").querySelector(".single").textContent = text; shut(); window.chose?.("${id}", text); });
        list.append(option);
      }
      input.closest(".control").append(list);
      input.setAttribute("aria-expanded", "true"); input.setAttribute("aria-controls", list.id);
    });
    input.addEventListener("blur", shut);
  })();</script>`;

const search = (port) => `<div class="field"><label for="candidate-location">Location (City)*</label>
  <div class="control"><div class="value"><span class="single"></span><input id="candidate-location" role="combobox" autocomplete="off"></div></div></div>
  <script>(() => {
    const input = document.getElementById("candidate-location");
    let list = null;
    input.addEventListener("input", async () => {
      if (input.value.length < 3) return;
      const found = await (await fetch("http://geo.test:${port}/v1/autocomplete?text=" + encodeURIComponent(input.value))).json();
      list?.remove();
      list = document.createElement("div"); list.id = "places"; list.setAttribute("role", "listbox");
      for (const text of found) {
        const option = document.createElement("div"); option.setAttribute("role", "option"); option.textContent = text;
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => { input.closest(".control").querySelector(".single").textContent = text; input.value = ""; list.remove(); });
        list.append(option);
      }
      input.closest(".control").append(list); input.setAttribute("aria-controls", "places");
    });
  })();</script>`;

/** A file box whose page posts the file to the store as soon as it is attached. */
const upload = (port, extra = "") => `<label for="resume">Resume/CV*</label><input id="resume" type="file" accept=".pdf,.docx" style="position:absolute;width:1px;height:1px;opacity:0">
  <script>window.post = (body, path = "/") => new Promise((done) => { const x = new XMLHttpRequest(); x.open("POST", "http://upload.test:${port}" + path); x.upload.onprogress = () => {}; x.onloadend = () => done(x.status); x.send(body); });
  document.getElementById("resume").addEventListener("change", async (event) => {
    const data = new FormData(); data.append("key", "1"); data.append("file", event.target.files[0]);
    window.file = event.target.files[0];
    ${extra}
    await window.post(data);
  });</script>`;

const OPTIONS = Array.from({ length: 18 }, (_, at) => `Source ${at + 1}`);
const PDF = Buffer.from("%PDF-1.4 invented resume of no one");
const file = { name: "invented.pdf", data: PDF.toString("base64") };

/** The height of a JPEG, from its frame header. */
function jpegHeight(bytes) {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) { at += 1; continue; }
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xc3) return (bytes[at + 5] << 8) | bytes[at + 6];
    at += 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
  }
  return 0;
}

const read = async (id, version = 1) =>
  until(async () => {
    const now = await run.report(id);
    return now.formVersion >= version || now.state === "ended" ? now : null;
  }, `reading ${version}`);

const by = (report, domId) => report.fields.find((field) => field.domId === domId);

/** Sends values by control id; every other field is left. */
async function send(id, report, values, extra = {}) {
  const planned = Object.entries(values).map(([domId, value]) => ({ key: by(report, domId).key, ...value }));
  const left = report.fields
    .filter((field) => field.status === "waiting" && !planned.some((value) => value.key === field.key))
    .map((field) => ({ key: field.key, note: "question" }));
  const answer = await run.call("PUT", `/fills/${id}/plan`, { formVersion: report.formVersion, values: planned, left, ...extra });
  assert.equal(answer.status, 204, JSON.stringify(answer.body));
}

const text = (value) => ({ value, compare: "exact" });
const posts = () => site.requests.filter((request) => !["GET", "HEAD", "OPTIONS"].includes(request.method));
const shown = (id, domId) =>
  run.page(id).evaluate((of) => document.getElementById(of).closest(".control").querySelector(".single").textContent, domId);

const whole = (port) => {
  const fields = `<label for="first_name">First Name*</label><input id="first_name">
  <label for="email">Email*</label><input id="email" type="email">
  ${menu("heard", "How did you hear?*", OPTIONS)}
  ${menu("auth", "Authorized to work?*", ["Yes", "No"])}
  <fieldset><legend>Do you agree it is Tuesday?</legend><input type="radio" name="day" id="day_yes"><label for="day_yes">Yes</label><input type="radio" name="day" id="day_no"><label for="day_no">No</label></fieldset>
  <label for="level">Level</label><select id="level"><option value="">Select</option><option value="1">Junior</option><option value="2">Senior</option></select>
  <label for="why">Why us?</label><textarea id="why" maxlength="600"></textarea>
  ${search(port)}
  <label for="cover_letter">Cover Letter</label><textarea id="cover_letter"></textarea>
  ${upload(port)}
  <div style="height:2400px" aria-hidden="true"></div>`;
  return page("", fields);
};

const values = {
  first_name: text("Zoe"),
  email: text("zoe@example.com"),
  heard: { choose: ["Source 7"] },
  auth: { choose: ["Yes"] },
  day_yes: { choose: ["No"] },
  level: { choose: ["Senior"] },
  why: text("I like the work."),
  "candidate-location": { search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] } },
  cover_letter: text("Dear team,\n\nHello.\n\nZoe"),
  resume: { file },
};

describe("a whole form", () => {
  it("ac1: fills every kind of field, uploads the file once and sends nothing else", async () => {
    site.requests.length = 0;
    const id = await run.start(site.address("whole", whole));
    const report = await read(id);
    assert.equal(by(report, "heard").options.length, 18);
    assert.deepEqual(by(report, "auth").options, ["Yes", "No"]);
    assert.deepEqual(by(report, "candidate-location").options, []);
    assert.equal(by(report, "why").maxLength, 600);
    await send(id, report, values);
    const done = await run.reaches(id, "done");
    const failed = done.fields.filter((field) => field.status !== "filled").map((field) => `${field.domId} ${field.status}`);
    assert.deepEqual(failed, []);
    assert.equal(await shown(id, "heard"), "Source 7");
    assert.equal(await shown(id, "candidate-location"), "Chicago, Illinois, United States");
    // The picture kept at the end is of the whole form, not of the viewport.
    const [viewport, pageHeight] = await run.page(id).evaluate(() => [innerHeight, document.documentElement.scrollHeight]);
    assert.ok(pageHeight > viewport, "the form is taller than the viewport");
    const kept = await run.call("GET", `/fills/${id}/frame?after=0`);
    const height = jpegHeight(kept.body);
    assert.ok(height >= pageHeight - 2, `picture ${height}px, page ${pageHeight}px`);
    const held = await run.page(id).evaluate(() => ({
      day: document.getElementById("day_no").checked,
      level: document.getElementById("level").value,
      cover: document.getElementById("cover_letter").value,
      file: document.getElementById("resume").files[0].name,
    }));
    assert.deepEqual(held, { day: true, level: "2", cover: "Dear team,\n\nHello.\n\nZoe", file: "invented.pdf" });
    assert.equal(posts().length, 1);
    assert.ok(posts()[0].body.includes(PDF.toString()));
    await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  });

  it("a select whose first option is the one chosen is filled, and read back as chosen", async () => {
    const fields = `<input id="email" type="email"><label for="grade">Grade*</label><select id="grade"><option value="1">Junior</option><option value="2">Senior</option></select>`;
    const id = await run.start(site.address("first_option", page("", fields)));
    const report = await read(id);
    await send(id, report, { grade: { choose: ["Junior"] } });
    const done = await run.reaches(id, "done");
    // The browser shows the first option before anything is chosen, so it may be already there; either way it is filled.
    assert.ok(["filled", "already_there"].includes(by(done, "grade").status), JSON.stringify(by(done, "grade")));
    assert.equal(await run.page(id).evaluate(() => document.getElementById("grade").value), "1");
    await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  });

  it("a checkbox group changed in a later plan unticks the box the worker ticked before", async () => {
    const fields = `<input id="email" type="email"><fieldset><legend>Sources*</legend>
      <input type="checkbox" name="src" id="src_a"><label for="src_a">Alpha</label>
      <input type="checkbox" name="src" id="src_b"><label for="src_b">Beta</label></fieldset>`;
    const id = await run.start(site.address("group", page("", fields)));
    const first = await read(id);
    await send(id, first, { src_a: { choose: ["Alpha"] } }, { hold: true });
    await run.reaches(id, "filled");
    const second = await read(id, 2);
    await send(id, second, { src_a: { choose: ["Beta"] } }, { hold: true });
    const again = await read(id, 3);
    await run.reaches(id, "filled");
    assert.equal(by(again, "src_a").status, "filled");
    const ticked = await run.page(id).evaluate(() => [document.getElementById("src_a").checked, document.getElementById("src_b").checked]);
    assert.deepEqual(ticked, [false, true]);
    await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  });

  // A multi-select menu: each option toggles a chip, and the chips stand in the field beside the input.
  const multi = (id, label, options) => `<div class="field"><label for="${id}">${label}</label>
    <div class="control"><div class="value" id="chips-${id}"></div><input id="${id}" role="combobox" aria-expanded="false" autocomplete="off"></div></div>
    <script>(() => {
      const input = document.getElementById("${id}");
      const chips = document.getElementById("chips-${id}");
      let list = null;
      const shut = () => { list?.remove(); list = null; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-controls"); };
      input.addEventListener("click", () => {
        if (list) return;
        list = document.createElement("div");
        list.id = "list-${id}"; list.setAttribute("role", "listbox"); list.setAttribute("aria-multiselectable", "true");
        for (const text of ${JSON.stringify(options)}) {
          const option = document.createElement("div");
          option.setAttribute("role", "option"); option.textContent = text;
          option.addEventListener("mousedown", (event) => event.preventDefault());
          option.addEventListener("click", () => {
            const chip = [...chips.children].find((child) => child.textContent === text);
            if (chip) chip.remove();
            else { const span = document.createElement("span"); span.textContent = text; chips.append(span); }
            shut();
          });
          list.append(option);
        }
        input.closest(".control").append(list);
        input.setAttribute("aria-expanded", "true"); input.setAttribute("aria-controls", list.id);
      });
      input.addEventListener("blur", shut);
    })();</script>`;
  for (const [name, one, two] of [
    ["replaces one choice with another", ["Alpha"], ["Beta"]],
    ["drops one choice and keeps another", ["Alpha", "Beta"], ["Alpha"]],
    ["only adds a choice", ["Alpha"], ["Alpha", "Beta"]],
  ]) {
    it(`a menu that takes several choices ${name} when a later plan changes it`, async () => {
      const fields = `<input id="email" type="email">${multi("skills", "Skills?*", ["Alpha", "Beta"])}`;
      const id = await run.start(site.address("several", page("", fields)));
      const first = await read(id);
      await send(id, first, { skills: { choose: one } }, { hold: true });
      await run.reaches(id, "filled");
      const second = await read(id, 2);
      await send(id, second, { skills: { choose: two } }, { hold: true });
      await read(id, 3);
      const done = await run.reaches(id, "filled");
      assert.equal(by(done, "skills").status, "filled");
      const chips = await run.page(id).evaluate(() => [...document.querySelectorAll("#chips-skills span")].map((chip) => chip.textContent));
      assert.deepEqual(chips.sort(), two);
      await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
    });
  }

  it("ac3: a submit button, a link and an overlay are never clicked", async () => {
    site.requests.length = 0;
    const list = (id, option) => `<label for="${id}">${id}</label><input id="${id}" role="combobox" aria-controls="l-${id}"><div id="l-${id}" role="listbox">${option}</div>`;
    const fields = `<input id="email" type="email">
    ${list("button", `<button type="submit" role="option" onclick="window.hit = 1">Yes</button>`)}
    ${list("linked", `<a href="/away"><div role="option" onclick="window.hit = 2">Yes</div></a>`)}
    <div style="position:relative">${list("covered", `<div role="option" onclick="window.hit = 3">Yes</div>`)}
    <button type="submit" onclick="window.hit = 4" style="position:absolute;inset:0;width:100%;height:100%;opacity:0.01">Send</button></div>
    ${list("labelled", `<label for="go"><div role="option" onclick="window.hit = 5">Yes</div></label>`)}
    <button id="go" type="submit" onclick="window.hit = 5">Go</button>
    ${list("labelled_wrap", `<label><div role="option" onclick="window.hit = 6">Yes</div><button type="submit" onclick="window.hit = 6">Go</button></label>`)}
    ${list("shadowed", `<div role="option" id="shadow_option" onclick="window.hit = 7">Yes</div>
    <script>document.getElementById("shadow_option").attachShadow({ mode: "open" }).innerHTML = '<button type="submit" onclick="window.hit = 7">Go</button>';</script>`)}`;
    const id = await run.start(site.address("traps", page("", fields)));
    const report = await read(id);
    const traps = ["button", "linked", "covered", "labelled", "labelled_wrap", "shadowed"];
    await send(id, report, Object.fromEntries(traps.map((domId) => [domId, { choose: ["Yes"] }])), { hold: true });
    const filled = await run.reaches(id, "filled");
    for (const domId of traps) assert.equal(by(filled, domId).status, "could_not_fill", domId);
    assert.equal(await run.page(id).evaluate(() => window.hit), undefined);
    assert.deepEqual(posts(), []);
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });

  it("ac3: choosing an option that tries to send sends nothing and goes nowhere", async () => {
    site.requests.length = 0;
    const extra = `<script>window.chose = (id) => {
      const form = document.getElementById("application");
      if (id === "a") form.submit();
      if (id === "b") form.requestSubmit();
      if (id === "c") fetch("/apply", { method: "POST", body: "x" }).catch(() => {});
      if (id === "d") navigator.sendBeacon("/apply", "x");
      if (id === "e") location.href = "/away";
    };</script>`;
    const fields = `<input id="email" type="email">${["a", "b", "c", "d", "e"].map((id) => menu(id, id, ["Yes"])).join("")}`;
    const id = await run.start(site.address("sends", page(extra, fields)));
    const report = await read(id);
    site.requests.length = 0;
    await send(id, report, Object.fromEntries(["a", "b", "c", "d", "e"].map((of) => [of, { choose: ["Yes"] }])));
    await run.reaches(id, "done");
    assert.deepEqual(posts(), []);
    assert.equal(site.requests.filter((request) => request.url.includes("/away") || request.url.includes("/apply")).length, 0);
    await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  });

  it("ac4: only the one upload of the file passes", async () => {
    const attempts = `
      const other = new FormData(); other.append("file", new Blob(["something else"]));
      window.tries = [];
      window.tries.push(window.post(other));
      window.tries.push(window.post(data, "/elsewhere"));
      const frame = document.createElement("iframe"); frame.srcdoc = "<script>parent.postMessage(0, '*')<\\/script>";
      frame.onload = () => { const x = new frame.contentWindow.XMLHttpRequest(); x.open("POST", "http://upload.test:" + location.port + "/"); x.send(data); };
      document.body.append(frame);
      setTimeout(() => window.post(data), 300);`;
    const fields = (port) => `<input id="email" type="email">${upload(port, attempts)}
      <script>const early = new FormData(); early.append("file", new Blob([${JSON.stringify(PDF.toString())}])); window.post(early);</script>`;
    site.requests.length = 0;
    const id = await run.start(site.address("narrow", (port) => page("", fields(port))));
    const report = await read(id);
    await send(id, report, { resume: { file } }, { hold: true });
    await run.reaches(id, "filled");
    await run.page(id).evaluate(() => window.post(window.file));
    await run.page(id).waitForTimeout(800);
    assert.equal(posts().length, 1, JSON.stringify(posts().map((p) => p.url)));
    assert.ok(posts()[0].body.includes(PDF.toString()));
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });

  it("a page that starts its post a while after the attach still gets the file", async () => {
    site.requests.length = 0;
    const id = await run.start(
      site.address("late", (port) => page("", `<input id="email" type="email">${upload(port, "await new Promise((done) => setTimeout(done, 1800));")}`)),
    );
    const report = await read(id);
    await send(id, report, { resume: { file } }, { hold: true });
    const done = await run.reaches(id, "filled");
    assert.equal(by(done, "resume").status, "filled");
    assert.equal(posts().length, 1, JSON.stringify(posts().map((p) => p.url)));
    assert.ok(posts()[0].body.includes(PDF.toString()));
    await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  });

  it("ac4: a post after the upload's window has closed is aborted, even when the count would allow it", async () => {
    // The rule allows five posts, so only the closed window can refuse the one made after the upload ended.
    const own = await startWorker({ hosts: { ...FORM_HOSTS, upload: { host: "upload.test", path: "/", max: 5 } } });
    try {
      site.requests.length = 0;
      const id = await own.start(site.address("closed", (port) => page("", `<input id="email" type="email">${upload(port)}`)));
      const report = await until(async () => {
        const now = await own.report(id);
        return now.formVersion > 0 ? now : null;
      });
      const resume = by(report, "resume");
      const plan = await own.call("PUT", `/fills/${id}/plan`, { formVersion: 1, values: [{ key: resume.key, file }], left: [], hold: true });
      assert.equal(plan.status, 204);
      await own.reaches(id, "filled");
      assert.equal(posts().length, 1);
      await own.page(id).evaluate(() => window.post(window.file));
      await own.page(id).waitForTimeout(800);
      assert.equal(posts().length, 1, JSON.stringify(posts().map((p) => p.url)));
      await own.call("DELETE", `/fills/${id}`, { reason: "finished" });
    } finally {
      await own.close();
    }
  });

  it("ac4: with no rule the upload is aborted and the résumé is left for you", async () => {
    const { upload: _, ...without } = FORM_HOSTS;
    const own = await startWorker({ hosts: { ...without, allowed: [...FORM_HOSTS.allowed, "upload.test"] } });
    try {
      site.requests.length = 0;
      const id = await own.start(site.address("ruleless", (port) => page("", `<input id="email" type="email">${upload(port)}`)));
      const report = await until(async () => {
        const now = await own.report(id);
        return now.formVersion > 0 ? now : null;
      });
      const resume = by(report, "resume");
      await own.call("PUT", `/fills/${id}/plan`, { formVersion: 1, values: [{ key: resume.key, file }], left: [] });
      const done = await own.reaches(id, "done");
      assert.deepEqual([by(done, "resume").status, by(done, "resume").note], ["left_for_you", "file"]);
      assert.deepEqual(posts(), []);
    } finally {
      await own.close();
    }
  });

  it("a choice the page clears before the review is not counted as filled", async () => {
    // The page clears the menu's shown choice when the email box is typed in, after the choice was read back.
    const extra = `<script>
    addEventListener("input", (event) => {
      if (event.target.id !== "email" || window.cleared) return;
      window.cleared = true;
      document.getElementById("clr").closest(".control").querySelector(".single").textContent = "";
    }, true);</script>`;
    const fields = `${menu("clr", "Clear me?*", ["Yes", "No"])}<input id="email" type="email">`;
    const id = await run.start(site.address("clears", page(extra, fields)));
    const report = await read(id);
    await send(id, report, { clr: { choose: ["Yes"] }, email: text("zoe@example.com") }, { hold: true });
    const done = await run.reaches(id, "filled");
    assert.equal(by(done, "clr").status, "could_not_fill");
    assert.equal(await shown(id, "clr"), "");
    await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  });

  it("ac7 and ac8: a new field is read after filling, only ours is filled again, and finish ends it", async () => {
    const extra = `<script>window.chose = (id, value) => {
      if (value === "Yes" && !document.getElementById("specify")) {
        document.getElementById("application").insertAdjacentHTML("afterbegin", '<label for="specify">Please specify*</label><input id="specify">');
      }
    };
    document.getElementById("last_name").value = "Someone";</script>`;
    const fields = `<input id="email" type="email"><label for="last_name">Last</label><input id="last_name">
      <label for="why">Why?</label><textarea id="why"></textarea>${menu("more", "More?", ["Yes", "No"])}`;
    const id = await run.start(site.address("reveal", page(extra, fields)));
    const first = await read(id);
    await send(id, first, { why: text("First try."), last_name: text("Mine"), more: { choose: ["Yes"] } }, { hold: true });
    const second = await run.reaches(id, "filled");
    assert.equal(second.formVersion, 2);
    assert.equal(by(second, "specify").status, "waiting");
    assert.equal(by(second, "why").status, "filled");
    assert.deepEqual([by(second, "last_name").status, by(second, "last_name").note], ["left_for_you", "has_other_text"]);
    await send(id, second, { why: text("Second try."), specify: text("A friend.") }, { hold: true });
    const third = await read(id, 3);
    await run.reaches(id, "filled");
    assert.equal(by(third, "more").status, "filled");
    const boxes = await run.boxes(id);
    assert.deepEqual([boxes.why, boxes.specify, boxes.last_name], ["Second try.", "A friend.", "Someone"]);
    assert.equal((await run.call("POST", `/fills/${id}/control`, { action: "finish" })).status, 200);
    await run.reaches(id, "done");
    assert.equal((await run.call("POST", `/fills/${id}/control`, { action: "finish" })).status, 409);
    await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  });
});
