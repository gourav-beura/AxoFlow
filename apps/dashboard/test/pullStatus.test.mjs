// What the board says about the search of the company boards (job ingest AC13 and AC15), the Found cards, and the job
// page of a job the search found (AC14). Every job here is invented.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import answersSample from "../../../packages/api/samples/answers.json" with { type: "json" };
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import profileSample from "../../../packages/api/samples/profile.json" with { type: "json" };
import { createApp, createRenderer, jobCards, visibleText } from "./render.mjs";

const SCORING = { state: "idle", sent: 0, waiting: 0, stale: 0, nextAt: null };

let live;
let samples;
let app;

before(async () => {
  live = await createRenderer();
  samples = await createRenderer({ samples: true });
  app = await createApp();
});
after(async () => {
  await app.close();
  await samples.close();
  await live.close();
});

const PULL = {
  on: true,
  titlesSaved: true,
  searched: true,
  running: null,
  lastFinished: { at: "2026-12-24T18:31:00.000Z", boardsRead: 1021, boards: 1068, newJobs: null },
  againAt: null,
  nextAt: "2026-12-25T00:00:00.000Z",
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
};

const found = {
  ...applicationFound.job,
  id: "900",
  company: "acme",
  source: "company board",
  stage: "found",
  location: "Remote - United States, Canada and several other places with a very long name",
  foundAt: "2026-12-24T18:00:00.000Z",
};

const board = (pull, jobs = [found]) =>
  live.component("/src/features/board/BoardPage.tsx", "BoardView", { jobs, pull: { ...PULL, ...pull } });
const text = async (pull, jobs) => visibleText(await board(pull, jobs)).replace(/\s+([.,])/g, "$1");

test("a finished search says when, how many boards and when next", async () => {
  const shown = await text({});
  assert.match(shown, /Last search finished .*Dec 24.* 1,021 of 1,068 company boards read\. Next: .*\d:\d\d/);
  assert.doesNotMatch(shown, /No open jobs match|left out by location|Add job titles/);
});

test("a search that has not started, and one that runs, each have their line", async () => {
  assert.match(await text({ lastFinished: null }), /The first search starts in about a minute\./);
  const running = await text({ running: { boardsRead: 412, boards: 1068 } });
  assert.match(running, /Looking for jobs: 412 of 1,068 company boards read\./);
  assert.doesNotMatch(running, /Last search finished/);
});

test("an empty result and a location left out say so, with one link to the answers", async () => {
  const none = await board({}, []);
  assert.match(visibleText(none), /No open jobs match your answers\./);
  assert.equal([...none.matchAll(/Edit answers/g)].length, 1);
  assert.match(none, /<a [^>]*href="\/profile"[^>]*>Edit answers<\/a>/);
  const some = await board({ leftOutByLocation: 214 }, []);
  assert.match(visibleText(some), /214 jobs with your titles were left out by location\./);
  assert.equal([...some.matchAll(/Edit answers/g)].length, 1);
  assert.match(await text({ leftOutByLocation: 1 }), /1 job with your titles was left out by location\./);
});

test("a search that added jobs does not also say that no open job matches, and one that added none still does", async () => {
  const added = await board({ lastFinished: { ...PULL.lastFinished, newJobs: 3 } }, []);
  assert.match(visibleText(added), /3 new jobs matched\./);
  assert.doesNotMatch(visibleText(added), /No open jobs match your answers/);
  const none = await board({ lastFinished: { ...PULL.lastFinished, newJobs: 0 } }, []);
  assert.match(visibleText(none), /No new jobs matched\./);
  assert.match(visibleText(none), /No open jobs match your answers\./);
});

test("answers saved after the last search began get no verdict, since no search has used them", async () => {
  const finished = await board({ searched: false }, []);
  const shown = visibleText(finished).replace(/\s+([.,])/g, "$1");
  assert.match(shown, /Last search finished .* Next: /);
  assert.match(shown, /It began before your answers were last saved, so it has not searched every board with them\. The next search will\./);
  assert.doesNotMatch(shown, /No open jobs match your answers/);
  assert.doesNotMatch(finished, /Edit answers/);
  const running = await text({ searched: false, lastFinished: null, running: { boardsRead: 3, boards: 9 } }, []);
  assert.match(running, /Looking for jobs: 3 of 9 company boards read\./);
  assert.match(running, /It began before your answers were last saved/);
  // Before any search there is nothing to explain.
  const first = await text({ searched: false, lastFinished: null }, []);
  assert.match(first, /The first search starts in about a minute\./);
  assert.doesNotMatch(first, /It began before/);
});

test("with no titles saved there is one note and one button, and with the search off one line", async () => {
  const none = await board({ titlesSaved: false });
  assert.match(visibleText(none), /No job titles saved\. Add the titles you want, and AxoFlow looks for matching jobs/);
  assert.match(none, /<a [^>]*class="btn pri"[^>]*href="\/profile"[^>]*>Add job titles<\/a>/);
  assert.doesNotMatch(visibleText(none), /Last search/);
  const off = await text({ on: false, titlesSaved: false, leftOutByLocation: 9 });
  assert.match(off, /Automatic job search is off on this server\./);
  assert.doesNotMatch(off, /No job titles|Last search|left out/);
});

test("the search line is not a live region, and the sample site has none", async () => {
  const line = /<div class="small pull-line">[\s\S]*?<\/div>/.exec(await board({}))[0];
  assert.doesNotMatch(line, /aria-live|role="status"/);
  assert.doesNotMatch(samples.html("/jobs"), /pull-line|company boards/);
});

test("a card in Found adds its location and the day it was found, and other columns do not", async () => {
  const saved = { ...found, id: "901", stage: "shortlisted" };
  const [first, second] = jobCards(await board({}, [found, saved]));
  assert.match(first.html, /class="loc" title="Remote - United States/);
  assert.match(first.text, /Found .*Dec.*24|Found .*24.*Dec/);
  assert.doesNotMatch(second.html, /class="loc"|class="found"/);
});

test("a remote card in Found has a gray Remote chip after its location, unless the location starts with the word", async () => {
  const chip = /<span class="chip gray">Remote<\/span>/;
  const at = (location, more = {}) => ({ ...found, location, remote: true, ...more });
  const cards = jobCards(
    await board({}, [
      at("Austin, TX (Remote)", { id: "910" }),
      at("Remote, United States", { id: "911" }),
      at("remote - Canada", { id: "912" }),
      { ...found, id: "913", location: "Austin, TX", remote: null },
      at("Remoteville (Remote)", { id: "914" }),
      at("Austin, TX (Remote)", { id: "915", stage: "shortlisted" }),
    ]),
  );
  const chipped = cards.filter((card) => chip.test(card.html)).map((card) => card.id);
  assert.deepEqual(chipped, ["910", "914"]);
  assert.match(cards[0].html, /class="loc"[^>]*>[^<]*<\/span><span class="chip gray">Remote</);
});

test("a remote job's page says Remote: Yes, and another has no Remote row", async () => {
  for (const [remote, rows] of [[true, 1], [null, 0]]) {
    const application = { ...applicationFound, job: { ...applicationFound.job, remote } };
    const page = await app.mount(`/jobs/${application.job.id}`);
    await page.answer(`/api/jobs/${application.job.id}`, 200, application);
    const terms = [...page.doc.querySelectorAll("dt")].filter((term) => term.textContent === "Remote");
    assert.equal(terms.length, rows);
    if (rows === 1) assert.equal(terms[0].nextSibling.textContent, "Yes");
    await page.unmount();
  }
});

test("past 300 found jobs the counts include the rest and the column says how many more", async () => {
  const shown = await text({ notShown: 150 });
  assert.match(shown, /151 jobs/);
  assert.match(shown, /Found 151/);
  assert.match(shown, /Showing the 1 newest\. 150 more match\. Narrow your titles or locations to see fewer\./);
  assert.match(await text({ notShown: 1 }), /Showing the 1 newest\. 1 more matches\. Narrow your titles/);
  const html = await live.component(
    "/src/features/board/BoardPage.tsx",
    "BoardView",
    { jobs: [found], pull: { ...PULL, notShown: 150 }, scoring: SCORING, writing: { on: true } },
    "/?q=acme",
  );
  assert.match(visibleText(html), /The search covers loaded jobs only\./);
});

test("a refresh updates the line and leaves the focus on its link", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, { jobs: [], pull: { ...PULL, running: { boardsRead: 1, boards: 9 }, leftOutByLocation: 2 }, scoring: SCORING, writing: { on: true } });
  const link = page.doc.body.querySelectorAll("a").find((a) => a.textContent === "Edit answers");
  await page.act(() => { link.focus(); });
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, { jobs: [], pull: { ...PULL, leftOutByLocation: 2 }, scoring: SCORING, writing: { on: true } });
  assert.match(page.doc.body.textContent, /Last search finished/);
  assert.equal(page.doc.activeElement, link);
  await page.unmount();
});

test("a refresh that takes the note away leaves the focus on its link", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, { jobs: [], pull: PULL, scoring: SCORING, writing: { on: true } });
  const link = page.doc.body.querySelectorAll("a").find((a) => a.textContent === "Edit answers");
  await page.act(() => { link.focus(); });
  await page.tick(30_000);
  await page.answer("/api/jobs", 200, { jobs: [], pull: { ...PULL, running: { boardsRead: 1, boards: 9 } }, scoring: SCORING, writing: { on: true } });
  assert.match(page.doc.body.textContent, /Looking for jobs/);
  assert.doesNotMatch(page.doc.body.textContent, /No open jobs match/);
  // Compared here, not by the assertion: its message for two elements that differ would print the whole page.
  assert.ok(page.doc.activeElement === link, "the link keeps the focus");
  assert.ok(page.doc.body.contains(link));
  await page.unmount();
});

test("the link opens the profile at the answers, with the focus on Edit answers", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, { jobs: [], pull: PULL, scoring: SCORING, writing: { on: true } });
  const link = page.doc.body.querySelectorAll("a").find((a) => a.textContent === "Edit answers");
  await page.click(link);
  await page.answer("/api/profile", 200, profileSample);
  await page.answer("/api/answers", 200, answersSample);
  assert.equal(page.doc.activeElement.textContent, "Edit answers");
  assert.equal(page.doc.activeElement.tagName.toLowerCase(), "button");
  await page.unmount();
});

test("a request for the answers that the profile's failed load never met is gone on a later visit", async () => {
  const page = await app.mount("/jobs");
  await page.answer("/api/jobs", 200, { jobs: [], pull: PULL, scoring: SCORING, writing: { on: true } });
  await page.click(page.doc.body.querySelectorAll("a").find((a) => a.textContent === "Edit answers"));
  await page.answer("/api/profile", 500, {});
  assert.match(page.doc.body.textContent, /Couldn't load your profile\./);
  await page.go("Jobs");
  await page.go("Profile and criteria");
  await page.answer("/api/profile", 200, profileSample);
  while (page.requests.some((request) => request.url === "/api/profile" && !request.done)) {
    await page.answer("/api/profile", 200, profileSample);
  }
  await page.answer("/api/answers", 200, answersSample);
  assert.match(page.doc.body.textContent, /Application answers/);
  assert.notEqual(page.doc.activeElement.textContent, "Edit answers");
  await page.unmount();
});

test("a found job's page shows when it was posted and why it matched, and a Workday job where the text is", async () => {
  const reason = 'matches target role "Software Engineer"; posting names 4 of your skills';
  const application = {
    ...applicationFound,
    job: { ...applicationFound.job, platform: "workday", reason },
    posting: { ...applicationFound.posting, description: null, postedAt: "2026-12-20T00:00:00.000Z" },
  };
  const page = await app.mount(`/jobs/${application.job.id}`);
  await page.answer(`/api/jobs/${application.job.id}`, 200, application);
  const shown = page.doc.body.textContent;
  assert.ok(shown.includes(reason));
  assert.match(shown, /Posted/);
  assert.match(shown, /The description is on the company’s page\./);
  await page.unmount();
});

// Job ingest part 2, AC10: a job in many places, with the description its details gave.
const PLACES = [
  "US, TX, Austin", "US, CA, Santa Clara", "US, WA, Redmond", "US, NY, New York", "US, MA, Boston",
  "US, CO, Denver", "CAN, BC, Remote", "CAN, ON, Toronto", "Belgrade", "Cluj-Napoca", "Bratislava", "Berlin",
].join(" · ");

test("a card keeps a long list of places on one line with its whole text as the title", async () => {
  const shown = await board({}, [{ ...found, location: PLACES }]);
  assert.ok(shown.includes(`class="loc" title="${PLACES}"`), shown);
});

test("a Workday job page with a description shows it as text, not the company's-page note", async () => {
  const description = "Build <b>things</b>.\nShip them.";
  const application = {
    ...applicationFound,
    job: { ...applicationFound.job, platform: "workday", location: PLACES },
    posting: { ...applicationFound.posting, description },
  };
  const page = await app.mount(`/jobs/${application.job.id}`);
  await page.answer(`/api/jobs/${application.job.id}`, 200, application);
  const shown = page.doc.body.textContent;
  assert.ok(shown.includes(description), "the markup is shown as written");
  assert.ok(shown.includes(PLACES));
  assert.doesNotMatch(shown, /The description is on the company’s page\./);
  await page.unmount();
});
