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
 * `hang` names typed texts that never answer, so the search wait ends with no result. A non-empty prefix of one of
 * those texts also hangs, so a later keystroke cannot redraw the list. `late` shows those texts that long after the
 * first query, even if a later query has already been typed, and they stay listed. `wipe` redraws a list that says
 * there is no result as soon as the late texts have been shown, before the list can settle.
 */
const search = (id, results, { delay = 0, busy = false, silent = false, open = null, linked = false, drop = false, redraw = false, shift = false, menu = false, hang = [], late = null, grow = null, wipe = null } = {}) => `<label for="${id}">Search*</label>
  <div class="control"><div class="value"><span class="single"></span><input id="${id}" role="combobox" autocomplete="off"></div></div>
  <script>(() => {
    const results = ${JSON.stringify(results)};
    const hang = ${JSON.stringify(hang)}.map((text) => text.toLowerCase());
    const late = ${JSON.stringify(late)};
    const grow = ${JSON.stringify(grow)};
    const wipe = ${JSON.stringify(wipe)};
    const input = document.getElementById("${id}");
    window.typed = window.typed ?? [];
    let list = null;
    let pending;
    let lateTimer;
    let redrawn = false;
    let shifted = false;
    let first = true;
    let arrived = null;
    let wiped = false;
    const hanging = (query) => query !== "" && hang.some((text) => text === query || text.startsWith(query));
    const show = (texts) => {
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
      for (const text of texts ?? results[input.value.trim().toLowerCase()] ?? []) {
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
    if (${menu}) input.addEventListener("click", () => show());
    input.addEventListener("input", () => {
      window.typed.push(input.value);
      const query = input.value.trim().toLowerCase();
      if (late !== null && first) {
        first = false;
        clearTimeout(lateTimer);
        lateTimer = setTimeout(() => {
          arrived = late.texts;
          show(arrived);
          if (wipe !== null) { wiped = true; arrived = null; show([]); }
        }, late.after);
      }
      if (wiped) { show([]); return; }
      if (arrived !== null) { show(arrived); return; }
      if (hanging(query)) { input.setAttribute("aria-busy", "true"); return; }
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
      if (grow !== null) {
        clearTimeout(pending);
        pending = setTimeout(() => show(grow.texts), grow.after);
      }
    });
  })();</script>`;

const CITY = "Chicago, Illinois, United States";
const CITY_OF = "City of Chicago, Illinois, United States";
const PLACE = { search: { query: "Chicago", retry: "Chicago IL", matches: [["Chicago"], ["IL", "Illinois"], ["United States"]] } };
const cities = {
  // The city alone finds only a place that is not this city, and the city with its region finds this one.
  retry: { chicago: ["Chicago Heights, Illinois, United States"], "chicago il": [CITY] },
  nomatch: { chicago: ["Chicago Heights, Illinois, United States"], "chicago il": ["Chicago Heights, Illinois, United States"] },
  several: { chicago: [CITY, CITY] },
  none: {},
  timeoutRetry: { "chicago il": [CITY] },
  timeoutNomatch: { "chicago il": ["Chicago Heights, Illinois, United States"] },
  timeoutSeveral: { "chicago il": [CITY, CITY] },
  cityOf: { chicago: [CITY_OF] },
  both: { chicago: [CITY, CITY_OF, "North Chicago, Illinois, United States"] },
  twoCityOf: { chicago: [CITY_OF, "city of chicago, illinois, united states"] },
  near: { chicago: ["North Chicago, Illinois, United States", "Chicago Heights, Illinois, United States", "West Chicago, Illinois, United States"] },
  wrongRegion: { chicago: ["City of Chicago, Indiana, United States"] },
  spaced: { chicago: ["city of  chicago, illinois, united states"] },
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
  const typed = await run.page(id).evaluate(() => window.typed ?? []);
  await run.call("DELETE", `/fills/${id}`, { reason: "finished" });
  return { field: by(done, "place"), shown, typed };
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
    // FAST menuWait is 500 ms. The fixture redraws the option on the first matches() just before the click, and that
    // stale click can take about 400 ms, so the retry often starts after the 500 ms window. Production menuWait is
    // 2000 ms; only this test uses that wait, so the retry can read the list again. Other tests keep FAST.
    const menuRun = await startWorker({ hosts: FORM_HOSTS, timings: { menuWait: 2000 } });
    try {
      const fields = `<label for="first_name">First Name*</label><input id="first_name">
  <label for="email">Email*</label><input id="email" type="email">
  ${search("place", { "": ["Yes", "No"] }, { menu: true, redraw: true })}
  <label for="last_name">Last Name*</label><input id="last_name">`;
      const id = await menuRun.start(site.address("menu", () => page("", fields)));
      const report = await until(async () => {
        const now = await menuRun.report(id);
        return now.formVersion >= 1 ? now : null;
      }, "reading");
      const answer = await menuRun.call("PUT", `/fills/${id}/plan`, {
        formVersion: report.formVersion,
        values: [{ key: by(report, "place").key, choose: ["Yes"] }],
        left: [],
      });
      assert.equal(answer.status, 204, JSON.stringify(answer.body));
      const done = await menuRun.reaches(id, "done");
      const field = by(done, "place");
      const shown = await menuRun.page(id).evaluate(() => document.querySelector("#place")?.closest(".control")?.querySelector(".single")?.textContent ?? "");
      await menuRun.call("DELETE", `/fills/${id}`, { reason: "finished" });
      assert.equal(field.status, "filled", JSON.stringify(field));
      assert.equal(shown, "Yes");
    } finally {
      await menuRun.close();
    }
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

  it("types the region once after a timeout and chooses the one matching place", async () => {
    const { field, shown, typed } = await fill("timeout_retry", cities.timeoutRetry, PLACE, { hang: ["Chicago"] });
    assert.equal(field.status, "filled", JSON.stringify(field));
    assert.equal(shown, CITY);
    assert.ok(typed.some((text) => text.trim() === "Chicago IL"), JSON.stringify(typed));
  });

  it("does not type a second query after a timeout when the plan has no retry", async () => {
    const { field, shown, typed } = await fill("timeout_noretry", cities.none, {
      search: { query: "Chicago", retry: null, matches: [["Chicago"], ["IL", "Illinois"]] },
    }, { hang: ["Chicago"] });
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "no_result_in_time", JSON.stringify(field));
    assert.equal(shown, "");
    assert.equal(typed.some((text) => text.trim() === "Chicago IL"), false, JSON.stringify(typed));
  });

  it("still requires a unique match after a timeout retry", async () => {
    const none = await fill("timeout_nomatch", cities.timeoutNomatch, PLACE, { hang: ["Chicago"] });
    assert.equal(none.field.status, "left_for_you");
    assert.equal(none.field.note, "no_match", JSON.stringify(none.field));
    assert.equal(none.shown, "");

    const two = await fill("timeout_several", cities.timeoutSeveral, PLACE, { hang: ["Chicago"] });
    assert.equal(two.field.status, "left_for_you");
    assert.equal(two.field.note, "several_matches", JSON.stringify(two.field));
    assert.equal(two.shown, "");
  });

  it("does not type the region after several matches", async () => {
    const { field, shown, typed } = await fill("several_noretry", cities.several, PLACE);
    assert.equal(field.note, "several_matches");
    assert.equal(shown, "");
    assert.equal(typed.some((text) => text.trim() === "Chicago IL"), false, JSON.stringify(typed));
  });

  it("does not type a second school query after a timeout", async () => {
    const name = "University of Michigan - Ann Arbor";
    const { field, typed } = await fill("school_timeout_retry", {}, { exact: { query: name, name } }, { hang: [name] });
    assert.equal(field.note, "no_result_in_time", JSON.stringify(field));
    assert.equal(typed.some((text) => text.trim() !== "" && !name.toLowerCase().startsWith(text.trim().toLowerCase())), false, JSON.stringify(typed));
  });

  it("chooses the one City of form of the city", async () => {
    const { field, shown } = await fill("city_of", cities.cityOf, PLACE);
    assert.equal(field.status, "filled", JSON.stringify(field));
    assert.equal(shown, CITY_OF);
  });

  it("prefers the exact city when the City of form is also listed", async () => {
    const { field, shown } = await fill("both_forms", cities.both, PLACE);
    assert.equal(field.status, "filled", JSON.stringify(field));
    assert.equal(shown, CITY);
  });

  it("prefers an exact city that arrives after a City of form in the same wait", async () => {
    const { field, shown } = await fill("later_exact", cities.cityOf, PLACE, {
      grow: { after: 300, texts: [CITY_OF, CITY] },
    });
    assert.equal(field.status, "filled", JSON.stringify(field));
    assert.equal(shown, CITY);
  });

  it("chooses nothing when two City of forms are equally good", async () => {
    const { field, shown } = await fill("two_city_of", cities.twoCityOf, PLACE);
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "several_matches", JSON.stringify(field));
    assert.equal(shown, "");
  });

  it("does not take City of a near name, or another prefix, for the city", async () => {
    const heights = await fill("city_of_heights", {
      chicago: ["City of Chicago Heights, Illinois, United States"],
      "chicago il": ["City of Chicago Heights, Illinois, United States"],
    }, PLACE);
    assert.equal(heights.field.note, "no_match", JSON.stringify(heights.field));
    assert.equal(heights.shown, "");

    const town = await fill("town_of", {
      chicago: ["Town of Chicago, Illinois, United States"],
      "chicago il": ["Town of Chicago, Illinois, United States"],
    }, PLACE);
    assert.equal(town.field.note, "no_match", JSON.stringify(town.field));
    assert.equal(town.shown, "");
  });

  it("does not take a near name for the city", async () => {
    const { field, shown } = await fill("near", cities.near, PLACE);
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "no_match", JSON.stringify(field));
    assert.equal(shown, "");
  });

  it("does not take City of the city in another region", async () => {
    const { field, shown } = await fill("wrong_region", cities.wrongRegion, PLACE);
    assert.equal(field.status, "left_for_you");
    assert.equal(field.note, "no_match", JSON.stringify(field));
    assert.equal(shown, "");
  });

  it("takes City of the city with different case and extra spaces", async () => {
    const { field, shown } = await fill("spaced", cities.spaced, PLACE);
    assert.equal(field.status, "filled", JSON.stringify(field));
    assert.equal(shown, "city of  chicago, illinois, united states");
  });

  it("matches late first-query results that arrive during the retry by the same place rule", async () => {
    const match = await fill("late_city", {}, PLACE, {
      hang: ["Chicago", "Chicago IL"],
      late: { after: 2000, texts: [CITY] },
    });
    assert.equal(match.field.status, "filled", JSON.stringify(match.field));
    assert.equal(match.shown, CITY);

    const cityOf = await fill("late_city_of", {}, PLACE, {
      hang: ["Chicago", "Chicago IL"],
      late: { after: 2000, texts: [CITY_OF] },
    });
    assert.equal(cityOf.field.status, "filled", JSON.stringify(cityOf.field));
    assert.equal(cityOf.shown, CITY_OF);

    const near = await fill("late_near", {}, PLACE, {
      hang: ["Chicago", "Chicago IL"],
      late: { after: 2000, texts: ["North Chicago, Illinois, United States"] },
    });
    assert.equal(near.field.status, "left_for_you");
    assert.equal(near.field.note, "no_match", JSON.stringify(near.field));
    assert.equal(near.shown, "");

    const two = await fill("late_two_city_of", {}, PLACE, {
      hang: ["Chicago", "Chicago IL"],
      late: { after: 2000, texts: [CITY_OF, "city of chicago, illinois, united states"] },
    });
    assert.equal(two.field.status, "left_for_you");
    assert.equal(two.field.note, "several_matches", JSON.stringify(two.field));
    assert.equal(two.shown, "");
  });

  it("leaves the field with no result in time when a late list is wiped before the retry wait ends", async () => {
    const { field, shown, typed } = await fill("late_wipe", {}, PLACE, {
      hang: ["Chicago", "Chicago IL"],
      late: { after: 2000, texts: [CITY] },
      wipe: true,
    });
    assert.equal(field.status, "left_for_you", JSON.stringify(field));
    assert.equal(field.note, "no_result_in_time", JSON.stringify(field));
    assert.equal(shown, "");
    const retryAt = typed.findIndex((text) => text.trim() === "Chicago IL");
    assert.ok(retryAt >= 0, JSON.stringify(typed));
    assert.equal(typed.slice(retryAt + 1).some((text) => text.trim() !== ""), false, JSON.stringify(typed));
  });
});
