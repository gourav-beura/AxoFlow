// The search boxes of a whole form: a city that needs its region typed after it, the reason a search gave no choice,
// and a school that is chosen only by its whole name. Every page is made by hand, and every value is invented.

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

/** A search box that shows, for each typed text, the results the map gives it. Nothing is shown for any other text. */
const search = (id, results) => `<label for="${id}">Search*</label>
  <div class="control"><div class="value"><span class="single"></span><input id="${id}" role="combobox" autocomplete="off"></div></div>
  <script>(() => {
    const results = ${JSON.stringify(results)};
    const input = document.getElementById("${id}");
    let list = null;
    input.addEventListener("input", () => {
      list?.remove();
      list = document.createElement("div"); list.id = "${id}-places"; list.setAttribute("role", "listbox");
      for (const text of results[input.value.trim().toLowerCase()] ?? []) {
        const option = document.createElement("div"); option.setAttribute("role", "option"); option.textContent = text;
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => { input.closest(".control").querySelector(".single").textContent = text; input.value = ""; list.remove(); });
        list.append(option);
      }
      input.closest(".control").append(list); input.setAttribute("aria-controls", list.id);
    });
  })();</script>`;

const CITY = "Chicago, Illinois, United States";
const cities = {
  // The city alone finds only a place that is not this city, and the city with its region finds this one.
  retry: { chicago: ["Chicago Heights, Illinois, United States"], "chicago il": [CITY] },
  nomatch: { chicago: ["Chicago Heights, Illinois, United States"], "chicago il": ["Chicago Heights, Illinois, United States"] },
  several: { chicago: [CITY, CITY] },
  none: {},
};

const by = (report, domId) => report.fields.find((field) => field.domId === domId);

/** Fills one search box with one value, and returns the field as the worker reports it at the end. */
async function fill(name, results, value) {
  const fields = `<label for="first_name">First Name*</label><input id="first_name">
  <label for="email">Email*</label><input id="email" type="email">
  ${search("place", results)}`;
  const id = await run.start(site.address(name, () => page("", fields)));
  const report = await until(async () => {
    const now = await run.report(id);
    return now.formVersion >= 1 ? now : null;
  }, "reading");
  const planned = { key: by(report, "place").key, ...value };
  const answer = await run.call("PUT", `/fills/${id}/plan`, { formVersion: report.formVersion, values: [planned], left: [] });
  assert.equal(answer.status, 204, JSON.stringify(answer.body));
  const done = await run.reaches(id, "done");
  const shown = await run.page(id).evaluate(() => document.querySelector("#place")?.closest(".control")?.querySelector(".single")?.textContent ?? "");
  await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  return { field: by(done, "place"), shown };
}

describe("a search box", () => {
  it("chooses the one result that is the city, region and country when the city alone finds none", async () => {
    const { field, shown } = await fill("retry", cities.retry, {
      search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
    });
    assert.equal(field.status, "filled", JSON.stringify(field));
    assert.equal(shown, CITY);
  });

  it("says that no result matches, after the region was typed too", async () => {
    const { field, shown } = await fill("nomatch", cities.nomatch, {
      search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
    });
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "no_match");
    assert.equal(shown, "");
  });

  it("says that more than one result matches, and leaves the box empty", async () => {
    const { field, shown } = await fill("several", cities.several, {
      search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
    });
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "several_matches");
    assert.equal(shown, "");
  });

  it("says that no result came in time, and leaves the box empty", async () => {
    const { field, shown } = await fill("none", cities.none, {
      search: { query: "Chicago", retry: null, matches: [["Chicago"], ["IL", "Illinois"]] },
    });
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "no_result_in_time");
    assert.equal(shown, "");
  });

  it("chooses a school only when one option has its whole name, and says so when none has", async () => {
    const schools = {
      "university of michigan": ["University of Michigan - Ann Arbor", "University of Michigan - Dearborn"],
      "university of michigan - ann arbor": ["University of Michigan - Ann Arbor", "University of Michigan - Dearborn"],
    };
    const name = "University of Michigan - Ann Arbor";
    const chosen = await fill("school_ok", schools, { exact: { query: name, name } });
    assert.equal(chosen.field.status, "filled", JSON.stringify(chosen.field));
    assert.equal(chosen.shown, name);

    const partial = await fill("school_partial", schools, { exact: { query: "University of Michigan", name: "University of Michigan" } });
    assert.equal(partial.field.status, "left_for_you");
    assert.equal(partial.field.note, "school");
    assert.equal(partial.shown, "");
  });
});
