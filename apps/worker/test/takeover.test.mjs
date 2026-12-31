// The user takes over a form (docs/adr/0065-take-over.md), against a local fixture server. Every input below goes through
// the worker's HTTP API, as the backend sends it, and every check reads the server or the page.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { FORM_HOSTS, PERSON, captchaFrame, fixtures, page, planFor, planned, startWorker, until } from "./support.mjs";

let site;
let run;

/** Keep-alives started by `takeOver`, stopped on `drop`, `stop`, or the suite `after`. */
const live = new Set();
/** The current keep-alive for a fill, so a later take-over of the same fill drops the earlier one. */
const byFill = new Map();

before(async () => {
  site = await fixtures();
  run = await startWorker({ hosts: { ...FORM_HOSTS, send: ["form.test"] } });
});
after(async () => {
  for (const drop of [...live]) drop();
  await run.close();
  site.close();
});

const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const posts = (from = 0) => site.requests.slice(from).filter((request) => request.method === "POST");
const stop = (id) => {
  byFill.get(id)?.();
  return run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
};
const SIZE = { width: 1000, height: 700 };
/** The user's page renews every 5s of a 20s lease. Tests use a 3s lease (one case 500ms), so keep well inside both. */
const KEEP_MS = 250;

/** A filled and approved form, which the worker finished. */
async function done(name, body, run_ = run) {
  const id = await planned(run_, site.address(name, body));
  await run_.reaches(id, "done");
  return id;
}

/** Takes over, and returns what sends input as the user's page does: it renews while connected. */
async function takeOver(id, size = SIZE, run_ = run) {
  const answer = await run_.call("POST", `/fills/${id}/hands`, size);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const { control } = answer.body;
  let seq = 0;
  let seen = size;
  let alive = true;
  let timer;
  byFill.get(id)?.();
  const drop = () => {
    if (!alive) return;
    alive = false;
    clearTimeout(timer);
    live.delete(drop);
    if (byFill.get(id) === drop) byFill.delete(id);
  };
  live.add(drop);
  byFill.set(id, drop);
  const tick = async () => {
    if (!alive) return;
    try {
      const out = await run_.call("POST", `/fills/${id}/hands/renew`, { control });
      if (!alive) return;
      if (out.status !== 200) {
        drop();
        return;
      }
    } catch {
      drop();
      return;
    }
    timer = setTimeout(() => { void tick(); }, KEEP_MS);
  };
  void tick();
  const post = async (events) => {
    seq += 1;
    const out = await run_.call("POST", `/fills/${id}/hands/input`, { control, seq, seen, events });
    for (const event of events) if (event.kind === "resize") seen = { width: event.width, height: event.height };
    return out;
  };
  const send = async (...events) => {
    const out = await post(events);
    assert.equal(out.status, 200, `input refused: ${out.status} ${JSON.stringify(out.body)}`);
    return out;
  };
  const middle = (selector) =>
    run_.page(id).locator(selector).evaluate((element) => {
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    }).then(async (at) => {
      // A frame of another site takes a press only once the scroll has been drawn.
      await pause(150);
      return at;
    });
  const click = async (selector) => {
    const at = await middle(selector);
    return send({ kind: "down", ...at }, { kind: "up", ...at });
  };
  const renew = () => run_.call("POST", `/fills/${id}/hands/renew`, { control });
  return { control, send, post, click, middle, renew, drop, answer: answer.body };
}

const key = (name, extra = {}) => ({ kind: "key", key: name, shift: false, ctrl: false, ...extra });
const text = (value) => ({ kind: "text", text: value });

describe("take over", () => {
  it("is taken from a finished, a needs-you and a paused fill, and from no other", async () => {
    const finished = await done("t1", page());
    assert.equal((await run.call("POST", `/fills/${finished}/hands`, SIZE)).status, 200);
    assert.equal((await run.report(finished)).state, "taken_over");

    const checked = await run.start(site.address("t2", page(captchaFrame(site.port))));
    await run.reaches(checked, "needs_you", "captcha");
    assert.equal((await run.call("POST", `/fills/${checked}/hands`, SIZE)).status, 200);

    const slow = await planned(run, site.address("t3", page()), PERSON);
    assert.equal((await run.call("POST", `/fills/${slow}/control`, { action: "pause" })).status, 200);
    await run.reaches(slow, "paused");
    assert.equal((await run.call("POST", `/fills/${slow}/hands`, SIZE)).status, 200);

    // Opening: the worker is reading, and there is nothing to hand over.
    const busy = await run.start(site.address("t4", page()));
    assert.equal((await run.call("POST", `/fills/${busy}/hands`, SIZE)).status, 409);
    for (const id of [finished, checked, slow, busy]) await stop(id);
    assert.equal((await run.call("POST", `/fills/${finished}/hands`, SIZE)).status, 409);
  });

  it("stops the worker for good: no plan and no control but Stop, and a solved check types nothing", async () => {
    const id = await run.start(site.address("t5", page(captchaFrame(site.port))));
    const report = await run.reaches(id, "needs_you", "captcha");
    await takeOver(id);
    assert.equal((await run.call("PUT", `/fills/${id}/plan`, planFor(report))).status, 409);
    for (const action of ["pause", "continue", "carry_on", "finish"]) {
      assert.equal((await run.call("POST", `/fills/${id}/control`, { action })).status, 409, action);
    }
    // The check goes away, as after the user solved it. The watch that would carry on has been cleared.
    await run.page(id).evaluate(() => document.querySelector("iframe").remove());
    await pause(600);
    assert.equal((await run.report(id)).state, "taken_over");
    assert.deepEqual(Object.values(await run.boxes(id)).filter((value) => value !== ""), []);
    assert.equal((await run.call("POST", `/fills/${id}/control`, { action: "stop" })).status, 200);
    await run.reaches(id, "ended", "stopped");
  });

  it("waits for the action in progress and empties the queue before it lifts", async () => {
    const id = await planned(run, site.address("t6", page()));
    await run.call("POST", `/fills/${id}/control`, { action: "pause" });
    await run.reaches(id, "paused");
    const before_ = await run.boxes(id);
    await takeOver(id);
    await pause(800);
    assert.deepEqual(await run.boxes(id), before_);
    await stop(id);
  });
});

const EVENTS = `<style>body{font:16px sans-serif} input,select,button{font-size:16px;margin:6px} #pad{width:200px;height:80px;background:#ccc}</style>
<label for="menu">Menu</label><div id="menu" tabindex="0">Open</div><ul id="list" hidden><li>Red</li><li>Blue</li></ul>
<label for="pick">Pick</label><select id="pick"><option>One</option><option>Two</option><option>Three</option></select>
<label><input type="checkbox" id="tick">Tick</label><div id="pad"></div><div style="height:2000px"></div>
<script>
window.log = [];
for (const name of ["keydown", "click"]) addEventListener(name, (e) => log.push(name + ":" + (e.key ?? e.target.id)), true);
menu.onclick = () => (list.hidden = false);
list.onclick = (e) => { menu.textContent = e.target.textContent; list.hidden = true; };
let from;
pad.onmousedown = (e) => (from = e.clientX);
pad.onmouseup = (e) => (window.dragged = e.clientX - from);
</script>`;

describe("the user's input", () => {
  it("reaches the page in order: click, type, paste, keys, tick, menu, select, drag, scroll and a check's frame", async () => {
    const id = await run.start(site.address("t7", page(EVENTS + captchaFrame(site.port))));
    await run.reaches(id, "needs_you", "captcha");
    const user = await takeOver(id);
    const box = run.page(id).locator("#question_1");
    await run.page(id).evaluate(() => { document.querySelector("iframe")?.scrollIntoView(); });

    await user.click("#question_1");
    await user.send(key("a", { ctrl: true }), text("abcd"), key("Backspace"), key("ArrowLeft"), text("X"));
    assert.equal(await box.inputValue(), "abXc");
    await user.send({ kind: "paste", text: " pasted" });
    assert.equal(await box.inputValue(), "abX pastedc");
    await user.send(key("Tab"));
    assert.equal(await run.page(id).evaluate(() => document.activeElement.id), "question_2");

    await user.click("#tick");
    assert.equal(await run.page(id).locator("#tick").isChecked(), true);

    await user.click("#menu");
    await user.click("#list li:nth-child(2)");
    assert.equal(await run.page(id).locator("#menu").textContent(), "Blue");

    const opened = await user.click("#pick");
    assert.deepEqual(opened.body.menu.options.map((o) => o.label), ["One", "Two", "Three"]);
    const chosen = await user.send({ kind: "choose", menu: opened.body.menu.id, options: [2] });
    assert.equal(chosen.body.menu, null);
    assert.equal(await run.page(id).locator("#pick").inputValue(), "Three");

    const start = await user.middle("#pad");
    await user.send({ kind: "down", ...start }, { kind: "move", x: start.x + 60, y: start.y }, { kind: "up", x: start.x + 60, y: start.y });
    assert.equal(await run.page(id).evaluate(() => window.dragged), 60);

    const top = await run.page(id).evaluate(() => { scrollTo(0, 0); return scrollY; });
    await user.send({ kind: "wheel", x: 10, y: 10, dx: 0, dy: 400 });
    await until(async () => (await run.page(id).evaluate(() => scrollY)) > top, "the scroll");

    const from = site.requests.length;
    const frame = await user.middle("iframe[src*=challenge]");
    await user.send({ kind: "down", x: frame.x - 100, y: frame.y - 20 }, { kind: "up", x: frame.x - 100, y: frame.y - 20 });
    await until(() => site.requests.slice(from).some((request) => request.url.includes("/touched?")), "the frame's event");

    // Enter in a text box submits the form, as in any browser.
    await user.click("#first_name");
    await user.send(text("Zoe"), key("Enter"));
    await until(() => posts(from).some((request) => request.url.endsWith("/apply")), "the post");
    await stop(id);
  });

  it("is applied once and in order, and is dropped when it was made on another layout", async () => {
    const id = await done("t8", page());
    const user = await takeOver(id);
    await user.click("#question_1");
    await user.send(key("a", { ctrl: true }), text("one"));
    const again = (seq, events, seen = SIZE) =>
      run.call("POST", `/fills/${id}/hands/input`, { control: user.control, seq, seen, events });
    // The same number again, and an older one, do nothing.
    assert.equal((await again(2, [text("one")])).status, 200);
    assert.equal((await again(1, [text("zero")])).status, 200);
    assert.equal(await run.page(id).locator("#question_1").inputValue(), "one");
    // A point on a picture of another size is not passed on.
    const at = await user.middle("#question_2");
    assert.equal((await again(9, [{ kind: "down", ...at }, { kind: "up", ...at }], { width: 1000, height: 690 })).status, 200);
    assert.equal(await run.page(id).evaluate(() => document.activeElement.id), "question_1");
    await stop(id);
  });

  it("refuses what is outside the page, too long, unknown or malformed, and passes none of it on", async () => {
    const id = await done("t9", page());
    const user = await takeOver(id);
    await user.click("#question_1");
    await user.send(key("a", { ctrl: true }), text("kept"));
    const batches = [
      [{ kind: "down", x: 1000, y: 5 }],
      [{ kind: "down", x: -1, y: 5 }],
      [{ kind: "text", text: "a".repeat(5001) }],
      [key("F5")],
      [key("l", { ctrl: true })],
      [{ kind: "resize", width: 100, height: 100 }],
      [{ kind: "run", script: "x" }],
      Array.from({ length: 65 }, () => text("a")),
      [text("never"), key("F12")],
    ];
    for (const events of batches) assert.equal((await user.post(events)).status, 400, JSON.stringify(events[0]));
    assert.equal(await run.page(id).locator("#question_1").inputValue(), "kept");
    await stop(id);
  });

  it("lays the page out at the user's size and brings the focused box into view", async () => {
    const id = await done("t10", page("<meta name=viewport content='width=device-width'>"));
    const user = await takeOver(id, { width: 390, height: 700 });
    assert.equal(await run.page(id).evaluate(() => innerWidth), 390);
    await user.click("#question_2");
    await user.send({ kind: "resize", width: 390, height: 260 });
    const shown = await run.page(id).evaluate(() => {
      const box = document.activeElement.getBoundingClientRect();
      return { bottom: box.bottom, height: innerHeight, wide: document.documentElement.scrollWidth };
    });
    assert.equal(shown.height, 260);
    assert.ok(shown.bottom <= 260, String(shown.bottom));
    const boxes = (await user.renew()).body.boxes;
    assert.ok(boxes.length > 0);
    await stop(id);
  });
});

const FILE_PAGE = (port) => page(`<button type="button" id="choose">Attach</button>
<input type="file" id="extra" accept=".pdf" style="display:none">
<script>choose.onclick = () => extra.click();
extra.onchange = () => fetch("http://upload.test:${port}/", { method: "POST", mode: "no-cors", body: extra.files[0] });</script>`);

describe("a file", () => {
  it("goes to the box that asked for it, and its upload passes once", async () => {
    const id = await done("t11", FILE_PAGE(site.port));
    const user = await takeOver(id);
    const from = site.requests.length;
    const asked = (await user.click("#choose")).body.file;
    assert.ok(asked, "the box asked for a file");
    const file = (name, type, data) =>
      run.call("POST", `/fills/${id}/hands/file`, { control: user.control, box: asked.id, name, type, data });
    const content = Buffer.from("%PDF-1.7 the user's own file").toString("base64");
    assert.equal((await file("cv.png", "image/png", content)).status, 422);
    assert.equal((await file("cv.pdf", "application/pdf", Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64"))).status, 400);
    assert.equal((await file("../cv.pdf", "application/pdf", content)).status, 400);
    assert.equal((await file("cv.pdf", "application/pdf", content)).status, 200);
    await until(() => posts(from).length === 1, "the upload");
    assert.equal(posts(from)[0].body, "%PDF-1.7 the user's own file");
    // No other body reaches the upload host, and the same file does not go twice.
    await run.page(id).evaluate((port) => {
      void fetch(`http://upload.test:${port}/`, { method: "POST", mode: "no-cors", body: "other" }).catch(() => {});
      void fetch(`http://upload.test:${port}/`, { method: "POST", mode: "no-cors", body: document.querySelector("#extra").files[0] }).catch(() => {});
    }, site.port);
    await pause(400);
    assert.equal(posts(from).length, 1);
    await stop(id);
  });
});

describe("submitting", () => {
  it("sends exactly one post when the user presses Submit, shows the answer and says it was sent", async () => {
    const id = await done("t12", page());
    const from = site.requests.length;
    const user = await takeOver(id);
    assert.deepEqual((await run.report(id)).takeOver, { connected: true, sends: "none", blocked: null });
    await user.click("button[type=submit]");
    await run.page(id).locator("h1").waitFor();
    assert.equal(posts(from).length, 1);
    assert.equal((await run.report(id)).takeOver.sends, "sent");
    const picture = await run.call("GET", `/fills/${id}/frame?after=0`);
    assert.equal(picture.status, 200);
    await stop(id);
    assert.equal((await run.report(id)).takeOver.sends, "sent");
  });

  it("says that the answer was an error status", async () => {
    const id = await done("t13", page().replace('action="/apply"', 'action="/nowhere"'));
    const user = await takeOver(id);
    await user.click("button[type=submit]");
    await until(async () => (await run.report(id)).takeOver.sends === "failed", "the status");
    await stop(id);
  });

  it("names the host of a send it refused, and counts nothing as sent", async () => {
    const id = await done("t14", page().replace('action="/apply"', `action="http://elsewhere.test:${site.port}/apply"`));
    const user = await takeOver(id);
    await user.click("button[type=submit]");
    await until(async () => (await run.report(id)).takeOver.blocked === "elsewhere.test", "the refusal");
    assert.equal((await run.report(id)).takeOver.sends, "none");
    await stop(id);
  });

  it("closes a new window, so that the form is not frozen", async () => {
    const id = await done("t15", page('<a id="link" target="_blank" href="/embed/job_app?for=t15&token=2">Terms</a>'));
    const user = await takeOver(id);
    await user.click("#link");
    await user.click("#question_1");
    await user.send(text("still here"));
    assert.ok((await run.page(id).locator("#question_1").inputValue()).includes("still here"));
    await stop(id);
  });
});

/** A page whose own script never stops trying to send. */
const KEEPS_TRYING = `<iframe name="sink"></iframe><form id="auto" method="post" action="/auto" target="sink"><input name="a" value="1"></form>
<script>setInterval(() => {
  fetch("/ping", { method: "POST", body: "typed" }).catch(() => {});
  navigator.sendBeacon("/beacon", "typed");
  auto.requestSubmit(); auto.submit();
}, 100);</script>`;

describe("the block", () => {
  it("lets nothing out before the take-over or after its renewals stop, and only while it is renewed", async () => {
    const id = await done("t16", page(KEEPS_TRYING));
    const from = site.requests.length;
    await pause(700);
    assert.deepEqual(posts(from), []);
    const user = await takeOver(id);
    await until(() => posts(from).some((r) => r.url.endsWith("/ping")) && posts(from).some((r) => r.url.endsWith("/auto")), "sends");
    for (let at = 0; at < 4; at += 1) {
      await pause(1000);
      assert.equal((await user.renew()).status, 200);
    }
    const renewed = site.requests.length;
    await pause(600);
    assert.ok(posts(renewed).length > 0, "still sends while renewed");
    user.drop();
    await until(async () => !(await run.report(id)).takeOver.connected, "the lapse");
    await pause(500);
    const lapsed = site.requests.length;
    await pause(1200);
    assert.deepEqual(posts(lapsed), []);
    // Input is refused until the page renews, and then it works on the same page.
    assert.equal((await user.post([text("x")])).status, 409);
    assert.equal((await user.renew()).status, 200);
    await until(() => posts(lapsed).length > 0, "sends again");
    await stop(id);
  });

  it("holds the form while the user is away and ends it at the limit, with what they typed still there before", async () => {
    const own = await startWorker({ timings: { lease: 500, hold: 2500 } });
    const id = await done("t17", page(), own);
    const user = await takeOver(id, SIZE, own);
    await user.click("#question_2");
    await user.send(text("my words"));
    user.drop();
    await until(async () => !(await own.report(id)).takeOver.connected, "the lapse");
    const back = await takeOver(id, SIZE, own);
    assert.equal(await own.page(id).locator("#question_2").inputValue(), "my words");
    await back.send(text("."));
    back.drop();
    await own.reaches(id, "ended", "parked");
    assert.equal((await back.renew()).status, 409);
    await own.close();
  });

  it("closes a form that stands with no input", async () => {
    const own = await startWorker({ timings: { idle: 800 } });
    const id = await done("t18", page(), own);
    const user = await takeOver(id, SIZE, own);
    await own.reaches(id, "ended", "parked");
    user.drop();
    await own.close();
  });
});

describe("the door", () => {
  it("takes input only with the take-over's own control ID, and the newest device wins", async () => {
    const id = await done("t19", page());
    const other = await done("t20", page());
    const input = (fill, control) =>
      run.call("POST", `/fills/${fill}/hands/input`, { control, seq: 1, seen: SIZE, events: [text("x")] });
    const laptop = await takeOver(id);
    // A fill that was not taken over has no door.
    assert.equal((await input(other, laptop.control)).status, 409);
    assert.equal((await run.call("POST", `/fills/${other}/hands/renew`, { control: laptop.control })).status, 409);
    assert.equal((await input(id, "0".repeat(32))).status, 409);
    assert.equal((await run.call("POST", `/fills/${id}/hands/input`, {}, "wrong")).status, 401);
    const phone = await takeOver(id, { width: 390, height: 700 });
    assert.notEqual(phone.control, laptop.control);
    assert.equal((await input(id, laptop.control)).status, 409);
    assert.equal((await run.call("POST", `/fills/${id}/hands/file`, {
      control: laptop.control, box: "none", name: "cv.pdf", type: "application/pdf", data: "YQ==",
    })).status, 409);
    assert.equal((await laptop.renew()).status, 409);
    assert.equal((await phone.renew()).status, 200);
    assert.equal(await run.page(id).evaluate(() => innerWidth), 390);
    await stop(id);
    await stop(other);
  });
});

describe("the code", () => {
  const read = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
  const sources = readdirSync(new URL("../src/", import.meta.url)).filter((name) => name.endsWith(".ts"));

  it("forwards free input and presses Enter in the input file only, which the filling code does not import", () => {
    const free = /\.keyboard\b|\.mouse\b|insertText|setFiles\(|\.press\(/;
    assert.deepEqual(sources.filter((name) => free.test(read(name))), ["hands.ts"]);
    for (const name of ["fill.ts", "choose.ts", "page.ts", "gate.ts", "fills.ts", "submit.ts"]) {
      assert.ok(!read(name).includes("./hands.ts"), name);
    }
    assert.deepEqual(sources.filter((name) => read(name).includes('"./hands.ts"')), ["server.ts"]);
    assert.deepEqual(sources.filter((name) => read(name).includes('"./submit.ts"')), ["server.ts"]);
    assert.ok(!read("fill.ts").includes("./submit.ts"));
    assert.ok(!read("choose.ts").includes("Submit"));
  });
});
