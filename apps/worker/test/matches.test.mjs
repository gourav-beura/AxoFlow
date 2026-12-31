// Show matches and a person pick on a held search box. Fixture pages only. Every value is invented.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { parseMatches, parsePersonPlan } from "../src/server.ts";
import { PERSON, fixtures, page, planned, startWorker } from "./support.mjs";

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

const CITY = "Chicago, Illinois, United States";
const OTHER = "Chicago Heights, Illinois, United States";

const searchBox = (results) => `
  <label for="first_name">First Name*</label><input id="first_name" required>
  <label for="last_name">Last Name*</label><input id="last_name">
  <label for="email">Email*</label><input id="email" type="email">
  <label for="city">City*</label>
  <div class="control"><div class="value"><span class="single"></span><input id="city" role="combobox" autocomplete="off"></div></div>
  <label for="question_2">Why us?</label><textarea id="question_2"></textarea>
  <script>(() => {
    const results = ${JSON.stringify(results)};
    const input = document.getElementById("city");
    let list = null;
    const show = () => {
      list?.remove();
      list = document.createElement("div"); list.id = "city-places"; list.setAttribute("role", "listbox");
      for (const text of results[input.value.trim().toLowerCase()] ?? []) {
        const option = document.createElement("div"); option.setAttribute("role", "option"); option.textContent = text;
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => {
          input.closest(".control").querySelector(".single").textContent = text; input.value = ""; list.remove();
        });
        list.append(option);
      }
      if (list.childElementCount === 0) list.textContent = "No options";
      input.closest(".control").append(list); input.setAttribute("aria-controls", list.id);
    };
    input.addEventListener("input", show);
  })();</script>`;

const finish = async (id) => {
  await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
};

describe("search matches", () => {
  it("reads a matches request and a person pick, and still refuses an agent search", () => {
    assert.deepEqual(parseMatches({ formVersion: 1, key: "f1", query: "Chicago" }), {
      formVersion: 1, key: "f1", query: "Chicago",
    });
    assert.equal(parseMatches({ formVersion: 1, key: "f1", query: "" }), null);
    assert.deepEqual(
      parsePersonPlan({ formVersion: 1, values: [{ key: "f1", pick: { query: "Chicago", text: CITY } }] }),
      { formVersion: 1, values: [{ key: "f1", pick: { query: "Chicago", text: CITY } }] },
    );
    assert.equal(parsePersonPlan({ formVersion: 1, values: [{ key: "f1", search: { query: "x", retry: null, matches: [] } }] }), null);
  });

  it("Show matches returns the live option texts and chooses none", async () => {
    const id = await planned(run, site.address("matches", page("", searchBox({ chicago: [CITY, OTHER] }))), PERSON);
    const done = await run.reaches(id, "done");
    const city = done.fields.find((field) => field.domId === "city");
    assert.equal(city.control, "combobox");
    assert.deepEqual(city.options, []);
    const listed = await run.call("PUT", `/fills/${id}/matches`, {
      formVersion: done.formVersion, key: city.key, query: "Chicago",
    });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.deepEqual(listed.body.options, [CITY, OTHER]);
    assert.equal(listed.body.reason, null);
    assert.equal((await run.report(id)).state, "done");
    const chosen = await run.page(id).evaluate(() => document.querySelector("#city").closest(".control").querySelector(".single").textContent);
    assert.equal(chosen, "");
    await finish(id);
  });

  it("Fill these chooses the picked option, and a missing pick stays empty", async () => {
    const id = await planned(run, site.address("pick", page("", searchBox({ chicago: [CITY, OTHER] }))), PERSON);
    const done = await run.reaches(id, "done");
    const city = done.fields.find((field) => field.domId === "city");
    await run.call("PUT", `/fills/${id}/matches`, { formVersion: done.formVersion, key: city.key, query: "Chicago" });
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: city.key, pick: { query: "Chicago", text: CITY } }],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    const after = filled.body.fields.find((field) => field.key === city.key);
    assert.equal(after.status, "filled");
    const chosen = await run.page(id).evaluate(() => document.querySelector("#city").closest(".control").querySelector(".single").textContent);
    assert.equal(chosen, CITY);
    await finish(id);
  });

  it("a pick whose text is gone leaves the field empty", async () => {
    const id = await planned(run, site.address("gone", page("", searchBox({ chicago: [CITY] }))), PERSON);
    const done = await run.reaches(id, "done");
    const city = done.fields.find((field) => field.domId === "city");
    const filled = await run.call("PUT", `/fills/${id}/answers`, {
      formVersion: done.formVersion,
      values: [{ key: city.key, pick: { query: "Chicago", text: OTHER } }],
    });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    const left = filled.body.fields.find((field) => field.key === city.key);
    assert.equal(left.status, "left_for_you");
    const chosen = await run.page(id).evaluate(() => document.querySelector("#city").closest(".control").querySelector(".single").textContent);
    assert.equal(chosen, "");
    await finish(id);
  });

  it("Show matches with no result says so and submits nothing", async () => {
    const from = site.requests.length;
    const id = await planned(run, site.address("none", page(`<script>
      window.entered = 0;
      document.addEventListener("keydown", (event) => { if (event.key === "Enter") window.entered += 1; });
      document.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); fetch("/apply", { method: "POST" }); });
    </script>`, searchBox({}))), PERSON);
    const done = await run.reaches(id, "done");
    const city = done.fields.find((field) => field.domId === "city");
    const listed = await run.call("PUT", `/fills/${id}/matches`, {
      formVersion: done.formVersion, key: city.key, query: "Nowhere",
    });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.deepEqual(listed.body.options, []);
    assert.equal(listed.body.reason, "no_match");
    assert.equal(site.requests.slice(from).filter((request) => request.method === "POST").length, 0);
    assert.equal(await run.page(id).evaluate(() => window.entered), 0);
    await finish(id);
  });

  it("Show matches is refused after take-over", async () => {
    const id = await planned(run, site.address("taken", page("", searchBox({ chicago: [CITY] }))), PERSON);
    const done = await run.reaches(id, "done");
    const city = done.fields.find((field) => field.domId === "city");
    const taken = await run.call("POST", `/fills/${id}/hands`, { width: 1280, height: 800 });
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    const listed = await run.call("PUT", `/fills/${id}/matches`, {
      formVersion: done.formVersion, key: city.key, query: "Chicago",
    });
    assert.equal(listed.status, 409);
    await run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
  });
});
