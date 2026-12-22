import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  confidence, decide, hardFilter, htmlToText, keyword, parseScoutVerdict, prescore,
  refusesSponsorship, requiredYears, screen, urlKey,
} from "../src/screen/index.ts";

const example = JSON.parse(readFileSync(new URL("../criteria.example.json", import.meta.url), "utf8"));
const job = { title: "Software Engineer", company: "Acme", url: "https://example.com/1" };

test("keywords match whole words only, unless starred", () => {
  assert.equal(keyword("AI")("Engineer, AI Platform"), true);
  assert.equal(keyword("AI")("Maintenance Lead"), false);
  assert.equal(keyword("java")("JavaScript Developer"), false);
  assert.equal(keyword("intern")("Internal Tools Engineer"), false);
  assert.equal(keyword("engineer*")("Head of Engineering"), true);
  assert.equal(keyword(".net")("Senior ASP.NET Developer"), true);
  assert.equal(keyword("c++")("C++ Developer"), true);
});

test("escaped HTML becomes plain lines", () => {
  assert.equal(htmlToText("&lt;ul&gt;&lt;li&gt;Node &amp;amp; React&lt;/li&gt;&lt;/ul&gt;"), "Node & React");
  assert.equal(htmlToText("latency < 5 ms and > 2"), "latency < 5 ms and > 2");
});

test("missing facts never rule a job out", () => {
  assert.equal(hardFilter(job, example.criteria, example.profile), null);
});

test("title, location and age filters give a reason", () => {
  const { criteria, profile } = example;
  const run = (extra: object) => hardFilter({ ...job, ...extra }, criteria, profile, Date.parse("2026-12-21"));
  assert.match(run({ title: "Engineering Manager" })!, /manager/);
  assert.match(run({ title: "Account Executive" })!, /wanted words/);
  assert.match(run({ location: "Bangalore, India" })!, /blocked/);
  assert.match(run({ location: "London" })!, /allowed list/);
  assert.equal(run({ location: "Remote, United States or India" }), null);
  assert.equal(run({ location: "N/A" }), null);
  assert.match(run({ postedAt: Date.parse("2026-06-01") })!, /days ago/);
});

test("sponsorship refusals are recognized, offers and questions are not", () => {
  for (const text of [
    "We are unable to offer visa sponsorship for this role.",
    "We cannot sponsor work visas.",
    "We don\u2019t currently sponsor visas.",
    "You must be authorized to work in the US without the need for sponsorship.",
    "Visa sponsorship is not available.",
  ]) assert.equal(refusesSponsorship(text), true, text);
  for (const text of [
    "We offer visa sponsorship.",
    "Will you now or in the future require sponsorship?",
    "If you do not require sponsorship, apply directly.",
  ]) assert.equal(refusesSponsorship(text), false, text);
});

test("only required years count", () => {
  assert.equal(requiredYears("5+ years of software experience. 2-4 years experience with AWS."), 5);
  assert.equal(requiredYears("3 to 5 years of experience building APIs"), 3);
  assert.equal(requiredYears("<h3>Requirements</h3><p>2 years experience</p><h3>Nice to have</h3><p>8 years experience in ML</p>"), 2);
  assert.equal(requiredYears("We have been building for 12 years."), null);
});

test("one posting gets one key", () => {
  assert.equal(urlKey("https://jobs.lever.co/acme/abc/apply?lever-source=LinkedIn"), "jobs.lever.co/acme/abc");
  assert.equal(
    urlKey("https://boards.greenhouse.io/acme/jobs/1?gh_src=x"),
    urlKey("https://job-boards.greenhouse.io/acme/jobs/1"),
  );
  assert.equal(
    urlKey("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Austin-TX/Engineer_JR123"),
    urlKey("https://acme.wd5.myworkdayjobs.com/Careers/job/Remote/Engineer_JR123"),
  );
  assert.notEqual(urlKey("https://acme.com/careers?gh_jid=1"), urlKey("https://acme.com/careers?gh_jid=2"));
});

test("pre-score: no evidence proceeds, a clear mismatch does not", () => {
  const { criteria, profile } = example;
  assert.equal(prescore(job, {}, {}).proceed, true);
  assert.equal(prescore({ ...job, title: "Account Executive" }, criteria, profile).proceed, false);
});

test("pre-score: pay alone never rejects", () => {
  const low = { ...job, salary: { max: 50000, currency: "USD" } };
  const result = prescore(low, { minSalary: { amount: 200000, currency: "USD" }, prescoreThreshold: 5 }, {});
  assert.equal(result.proceed, true);
  assert.equal(result.reason, "pay alone never rejects");
});

test("screen reports which step decided", () => {
  const { criteria, profile } = example;
  assert.equal(screen({ ...job, title: "Recruiter" }, criteria, profile).by, "filter");
  assert.equal(screen(job, criteria, profile).pass, true);
});

const verdict = (score: number, status = "supported", hardStops: string[] = []) =>
  parseScoutVerdict(JSON.stringify({
    score,
    hardStops,
    reason: "because",
    dimensions: Object.fromEntries(
      ["cvMatch", "direction", "pay", "culture", "redFlags"].map((name) => [name, { status, note: "" }]),
    ),
  }));

test("Scout scores map to actions", () => {
  assert.equal(decide(verdict(4.2)).action, "shortlist");
  assert.equal(decide(verdict(3.4)).action, "ask");
  assert.equal(decide(verdict(2.9)).action, "skip");
  assert.equal(decide(verdict(4.8, "unknown")).action, "ask");
  assert.equal(decide(verdict(4.8, "supported", ["requires clearance"])).action, "skip");
  assert.equal(decide(verdict(2.0), { sentByUser: true }).action, "shortlist");
  assert.equal(confidence(verdict(4, "partial")), "medium");
});

test("a malformed verdict is refused", () => {
  assert.throws(() => parseScoutVerdict('{"score": 9}'), /invalid Scout verdict/);
  assert.throws(() => parseScoutVerdict("Looks great!"));
});
