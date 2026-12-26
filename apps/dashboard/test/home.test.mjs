// Home's rules with no page: the address, the filters, the order, the places and the links. Every job here is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jobsHref } from "../src/components/hiddenFilter.ts";
import {
  homeFilters,
  homeHref,
  homeJobHref,
  homeQuery,
  isFiltered,
  matchesHome,
  newestFirst,
  platformName,
  shownPlace,
} from "../src/components/homeFilter.ts";
import { isListed } from "../src/components/jobStatus.ts";

const DEFAULTS = { text: "", source: "", location: "", remoteOnly: false, view: "cards", sort: "match", shown: 12 };

test("the filters are read from the address and written back to it", () => {
  assert.deepEqual(homeFilters(""), DEFAULTS);
  assert.equal(homeQuery(DEFAULTS), "");
  const set = { text: "data", source: "workday", location: "pune", remoteOnly: true, view: "list", sort: "match", shown: 36 };
  assert.deepEqual(homeFilters(homeQuery(set)), set);
});

test("an odd address does not break: the view falls back to cards and the number to 12", () => {
  for (const n of ["-12", "1e9", "99999999999", "abc", "12.5", "3", ""]) {
    assert.equal(homeFilters(`?n=${n}`).shown, 12, n);
  }
  assert.equal(homeFilters("?view=grid").view, "cards");
  assert.equal(homeFilters("?src=nowhere").source, "nowhere");
});

test("source, location and remote apply together", () => {
  const job = { platform: "workday", location: "Austin, TX · Pune, India · Remote", remote: true };
  const all = { ...DEFAULTS, source: "workday", location: " PUNE ", remoteOnly: true };
  assert.ok(matchesHome(job, all));
  assert.ok(!matchesHome({ ...job, platform: "greenhouse" }, all));
  assert.ok(!matchesHome({ ...job, location: null }, all));
  assert.ok(!matchesHome({ ...job, remote: null }, all));
  assert.ok(!matchesHome({ ...job, remote: false }, all));
  assert.ok(isFiltered(all));
  assert.ok(!isFiltered({ ...DEFAULTS, text: "  ", location: " ", view: "list", sort: "match", shown: 24 }));
});

test("a long list of places shows one, the first that holds the wanted text", () => {
  const three = "Austin, TX · Pune, India · Berlin, Germany";
  assert.deepEqual(shownPlace(three, ""), { place: "Austin, TX", more: 2 });
  assert.deepEqual(shownPlace(three, " pune "), { place: "Pune, India", more: 2 });
  assert.deepEqual(shownPlace("Belgrade", "x"), { place: "Belgrade", more: 0 });
  assert.equal(shownPlace(null, ""), undefined);
});

test("later days come first, and jobs of one day keep the API's order", () => {
  const at = (id, day, hour) => ({ id, foundAt: new Date(2026, 11, day, hour).toISOString() });
  const jobs = [at("a", 23, 1), at("b", 24, 1), at("c", 22, 1), at("d", 24, 23), at("e", 23, 9)];
  assert.deepEqual(newestFirst(jobs).map((job) => job.id), ["b", "d", "a", "e", "c"]);
});

test("Home and the board keep their own filters in their links", () => {
  const filters = { ...DEFAULTS, text: "data", view: "list" };
  const job = homeJobHref("7", filters);
  assert.equal(job, "/jobs/7?from=home&q=data&view=list");
  const search = job.slice(job.indexOf("?"));
  assert.equal(homeHref("/jobs/7", search), "/?q=data&view=list");
  assert.equal(homeHref("/", "?q=data"), "/?q=data");
  assert.equal(homeHref("/jobs", "?q=data"), "/");
  assert.equal(jobsHref(search), "/jobs");
  assert.equal(jobsHref("?q=data"), "/jobs?q=data");
});

test("saved, skipped and failed jobs are set aside, and a platform is capitalized", () => {
  assert.deepEqual(["found", "saved", "skipped", "failed", "submitted"].filter((stage) => isListed({ stage })), ["found", "submitted"]);
  assert.equal(platformName("greenhouse"), "Greenhouse");
});
