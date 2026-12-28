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

/**
 * A search box that shows, for each typed text, the results the map gives it. Nothing is shown for any other text.
 * A text with no result shows a list that says so. `delay` shows the results that long after the typing, and `busy`
 * never shows them, with the box saying it is still searching. `silent` never shows them and never says it is
 * searching, as a box that has not answered. `open` makes the box say it is open and show a list with that text from
 * the start, as the real boxes do, and `delay` then never says it is busy. `linked` puts each result inside a link, which a click may not reach, and `drop` empties the box a moment
 * after a result is chosen, as a page may.
 *
 * `redraw` puts a new element in place of the first result that the worker is about to click, and `shift` puts another
 * result above it once the worker has read it twice, which is when it takes the list as settled. Each happens once, as
 * when a late answer draws the list again. `menu` shows the results of the empty text when the box is clicked.
 */
const search = (id, results, { delay = 0, busy = false, silent = false, open = null, linked = false, drop = false, redraw = false, shift = false, menu = false } = {}) => `<label for="${id}">Search*</label>
  <div class="control"><div class="value"><span class="single"></span><input id="${id}" role="combobox" autocomplete="off"></div></div>
  <script>(() => {
    const results = ${JSON.stringify(results)};
    const input = document.getElementById("${id}");
    let list = null;
    let pending;
    let redrawn = false;
    let shifted = false;
    const show = () => {
      list?.remove();
      list = document.createElement("div"); list.id = "${id}-places"; list.setAttribute("role", "listbox");
      const make = (text) => {
        const option = document.createElement("div"); option.setAttribute("role", "option"); option.textContent = text;
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => {
          const single = input.closest(".control").querySelector(".single");
          single.textContent = text; input.value = ""; list.remove();
          if (${drop}) setTimeout(() => { single.textContent = ""; }, 150);
        });
        // The worker asks an option what it is just before it clicks it.
        if (${redraw}) option.matches = (selector) => {
          if (!redrawn) { redrawn = true; option.replaceWith(make(text)); }
          return Element.prototype.matches.call(option, selector);
        };
        let reads = 0;
        if (${shift} && text.startsWith("Chicago,")) Object.defineProperty(option, "textContent", { get() {
          if (++reads === 2 && !shifted) { shifted = true; queueMicrotask(() => list.prepend(make("Chicago Heights, Illinois, United States"))); }
          return text;
        } });
        return option;
      };
      for (const text of results[input.value.trim().toLowerCase()] ?? []) {
        const option = make(text);
        if (${linked}) { const link = document.createElement("a"); link.href = "#"; link.append(option); list.append(link); }
        else list.append(option);
      }
      if (list.childElementCount === 0) list.textContent = "No options";
      input.closest(".control").append(list); input.setAttribute("aria-controls", list.id);
    };
    const open = ${JSON.stringify(open)};
    if (open !== null) {
      list = document.createElement("div"); list.id = "${id}-places"; list.setAttribute("role", "listbox");
      list.style.minHeight = "10px"; list.textContent = open;
      input.closest(".control").append(list); input.setAttribute("aria-controls", list.id);
      input.setAttribute("aria-expanded", "true");
    }
    if (${menu}) input.addEventListener("click", show);
    input.addEventListener("input", () => {
      if (${silent}) return;
      if (${busy}) { input.setAttribute("aria-busy", "true"); return; }
      if (open !== null) {
        if (${delay} > 0) { clearTimeout(pending); pending = setTimeout(show, ${delay}); }
        return;
      }
      if (${delay} > 0) {
        input.setAttribute("aria-busy", "true");
        clearTimeout(pending);
        pending = setTimeout(() => { input.setAttribute("aria-busy", "false"); show(); }, ${delay});
        return;
      }
      show();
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
async function fill(name, results, value, options = {}) {
  const fields = `<label for="first_name">First Name*</label><input id="first_name">
  <label for="email">Email*</label><input id="email" type="email">
  ${search("place", results, options)}
  <label for="last_name">Last Name*</label><input id="last_name">`;
  const id = await run.start(site.address(name, () => page("", fields)));
  const report = await until(async () => {
    const now = await run.report(id);
    return now.formVersion >= 1 ? now : null;
  }, "reading");
  const planned = { key: by(report, "place").key, ...value };
  // A text typed after the search gives the page time to lose the chosen result before the form is checked.
  const later = options?.drop ? by(report, "last_name") : undefined;
  const values = later === undefined ? [planned] : [planned, { key: later.key, value: "Zoe ".repeat(15).trim(), compare: "exact" }];
  const answer = await run.call("PUT", `/fills/${id}/plan`, { formVersion: report.formVersion, values, left: [] });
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

  it("takes an answered empty list for no match, and types the region after the city", async () => {
    const { field, shown } = await fill("empty", cities.none, {
      search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
    });
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "no_match", JSON.stringify(field));
    assert.equal(shown, "");
  });

  it("waits for a result that comes after the menu's wait, within the search's wait", async () => {
    const { field, shown } = await fill("slow", cities.retry, {
      search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
    }, { delay: 700 });
    assert.equal(field.status, "filled", JSON.stringify(field));
    assert.equal(shown, CITY);
  });

  for (const [name, change, what] of [
    ["redraw", { redraw: true }, "is drawn again just before the click"],
    ["shift", { shift: true }, "moves down the list after the list was read"],
  ]) {
    it(`chooses the result that ${what}`, async () => {
      const { field, shown } = await fill(name, cities.retry, {
        search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
      }, change);
      assert.equal(field.status, "filled", JSON.stringify(field));
      assert.equal(shown, CITY);
    });
  }

  it("chooses a menu's option that is drawn again just before the click", async () => {
    const { field, shown } = await fill("menu", { "": ["Yes", "No"] }, { choose: ["Yes"] }, { menu: true, redraw: true });
    assert.equal(field.status, "filled", JSON.stringify(field));
    assert.equal(shown, "Yes");
  });

  it("says that a result could not be clicked without blaming the city", async () => {
    const { field, shown } = await fill("linked", cities.retry, {
      search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
    }, { linked: true });
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, null, JSON.stringify(field));
    assert.equal(shown, "");
  });

  it("does not count a chosen result that is gone when the form is checked", async () => {
    const { field } = await fill("drop", cities.retry, {
      search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
    }, { drop: true });
    assert.equal(field.status, "could_not_fill", JSON.stringify(field));
  });

  it("says that no result came in time for a box that never says it is searching", async () => {
    const { field, shown } = await fill("silent", cities.none, {
      search: { query: "Chicago", retry: null, matches: [["Chicago"], ["IL", "Illinois"]] },
    }, { silent: true });
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "no_result_in_time", JSON.stringify(field));
    assert.equal(shown, "");
  });

  for (const [name, shows] of [["open_empty", ""], ["open_loading", "Loading..."]]) {
    it(`does not take an open box that shows "${shows}" for one that found nothing`, async () => {
      const { field, shown } = await fill(name, cities.retry, {
        search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] },
      }, { open: shows, delay: 60000 });
      assert.equal(field.status, "left_for_you");
      assert.equal(field.note, "no_result_in_time", JSON.stringify(field));
      assert.equal(shown, "");

      const school = "University of Michigan - Ann Arbor";
      const late = await fill(`${name}_school`, {}, { exact: { query: school, name: school } }, { open: shows, delay: 60000 });
      assert.equal(late.field.note, "no_result_in_time", JSON.stringify(late.field));
    });
  }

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
    }, { busy: true });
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

  it("does not count a chosen school that is gone when the form is checked", async () => {
    const schools = { "university of michigan - ann arbor": ["University of Michigan - Ann Arbor"] };
    const name = "University of Michigan - Ann Arbor";
    const { field } = await fill("school_drop", schools, { exact: { query: name, name } }, { drop: true });
    assert.equal(field.status, "could_not_fill", JSON.stringify(field));
  });

  it("says that two options have the school's name, and that a school search came to no result in time", async () => {
    const twins = { "university of michigan - ann arbor": ["University of Michigan - Ann Arbor", "university of  michigan - ann arbor"] };
    const name = "University of Michigan - Ann Arbor";
    const two = await fill("school_twins", twins, { exact: { query: name, name } });
    assert.equal(two.field.status, "left_for_you");
    assert.equal(two.field.note, "school_several", JSON.stringify(two.field));
    assert.equal(two.shown, "");

    const late = await fill("school_late", {}, { exact: { query: name, name } }, { busy: true });
    assert.equal(late.field.status, "left_for_you");
    assert.equal(late.field.note, "no_result_in_time", JSON.stringify(late.field));
    assert.equal(late.shown, "");
  });
});
