// Taking over a filling form from the dashboard (docs/adr/0065-take-over.md). Every job and employer here is invented.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import applicationFound from "../../../packages/api/samples/application-found.json" with { type: "json" };
import jobsSample from "../../../packages/api/samples/jobs.json" with { type: "json" };
import takeOverSample from "../../../packages/api/samples/take-over.json" with { type: "json" };
import { alertsBetween, needsYou } from "../src/components/fills.ts";
import {
  createPointer,
  createSender,
  inBox,
  keyOf,
  pagePoint,
  screenSize,
} from "../src/features/application/takeOverInput.ts";
import { rowText } from "../src/features/home/fillingRows.ts";
import { createApp } from "./render.mjs";

let app;
before(async () => { app = await createApp(); });
after(async () => { await app.close(); });

const ID = applicationFound.job.id;
const application = (job = {}) => ({
  ...applicationFound,
  job: { ...applicationFound.job, platform: "greenhouse", stage: "shortlisted", applyQueue: "started", ...job },
});
const fill = (state, more = {}) => ({
  offer: "can_start",
  host: "job-boards.greenhouse.io",
  session: {
    id: "1-1", state, reason: null, startedAt: "2026-12-26T12:00:00.000Z", step: null, round: 1, verdict: null,
    problem: null, canTakeOver: state !== "ended", heldUntil: null, takeOver: null, formVersion: 1, formRead: true, canShare: false, share: null, personEdited: false, fields: [], ...more,
  },
});
const held = fill("needs_you", { reason: "captcha", heldUntil: "2026-12-26T12:30:00.000Z" });
const taken = (sends = "none", more = {}) =>
  fill("taken_over", { takeOver: { connected: true, sends, blocked: null, idleSoon: false, ...more } });

async function open(answer, job, { width } = {}) {
  const page = await app.mount(`/jobs/${ID}?tab=live`, width === undefined ? {} : { width });
  await page.answer(`/api/jobs/${ID}`, 200, application(job));
  await page.answer(`/api/jobs/${ID}/fill`, 200, answer);
  if (page.requests.some((request) => request.url === "/api/delegated-submit" && !request.done)) {
    await page.answer("/api/delegated-submit", 200, { mode: "off", masterOn: false });
  }
  return page;
}

const sent = (page, path) => page.requests.filter((r) => r.url === `/api/jobs/${ID}/${path}`);
const text = (page) => page.doc.body.textContent;
const form = (page) => page.doc.body.querySelector(".takeover");

async function takeOver(page, session = taken()) {
  await page.click(page.button("Submit it myself") ?? page.button("Submit it myself here"));
  assert.match(text(page), /Submit unlocks for this form/);
  const confirm = page.doc.body.querySelector('[aria-label="Submit it myself"]');
  await page.click([...confirm.querySelectorAll("button")].find((button) => button.textContent === "Submit it myself"));
  assert.match(text(page), /Handing you the form/);
  await page.answer(`/api/jobs/${ID}/fill/take-over`, 200, { ...takeOverSample, fill: session });
}

test("a held form offers Submit it myself, how long it is held, and a Stop that says it closes the form", async () => {
  const page = await open(held);
  assert.ok(page.button("Submit it myself"));
  assert.ok(page.button("Stop and close the form"));
  assert.match(text(page), /Held until /);
  assert.match(text(page), /Submit it myself and do the check yourself/);
  await page.click(page.button("Submit it myself"));
  assert.match(text(page), /Submit unlocks for this form. AxoFlow will not take the form back./);
  assert.equal(sent(page, "fill/take-over").length, 0);
  await page.click(page.button("Cancel"));
  assert.equal(sent(page, "fill/take-over").length, 0);
  await page.unmount();

  const filling = await open(fill("filling", { canTakeOver: false }));
  assert.equal(filling.button("Submit it myself"), undefined);
  await filling.unmount();
});

test("taking over sends the screen's size, says who is in control, and renews the connection", async () => {
  const page = await open(held);
  await takeOver(page);
  const [request] = sent(page, "fill/take-over");
  const size = JSON.parse(request.init.body);
  assert.ok(size.width >= 320 && size.height >= 200, request.init.body);
  assert.match(text(page), /You.re in control\. AxoFlow has stopped\./);
  assert.match(text(page), /Submit sends your application to the employer\./);
  assert.match(text(page), /Shift\+Escape returns to AxoFlow/);
  assert.equal(sent(page, "fill/renew").length, 1);
  assert.equal(sent(page, "fill/renew")[0].init.body, JSON.stringify({ control: takeOverSample.control }));
  await page.answer(`/api/jobs/${ID}/fill/renew`, 200, { input: takeOverSample.input });
  await page.tick(5_000);
  assert.equal(sent(page, "fill/renew").length, 2);

  // A renewal with no answer says that the form is held, and the next one that is answered takes it back.
  await page.answer(`/api/jobs/${ID}/fill/renew`, 503, { code: "fill_unavailable", message: "No answer." });
  assert.match(text(page), /Reconnecting\. Your form is held for 30 minutes\./);
  await page.tick(5_000);
  await page.answer(`/api/jobs/${ID}/fill/renew`, 200, { input: takeOverSample.input });
  assert.doesNotMatch(text(page), /Reconnecting\. Your form/);

  // Another device took control: this one says so and can take it back.
  await page.tick(5_000);
  await page.answer(`/api/jobs/${ID}/fill/renew`, 409, { code: "control_moved", message: "Moved." });
  assert.match(text(page), /Control moved to another device\./);
  await page.unmount();
});

test("after a send it asks, and a job is recorded as not submitted only on a second press", async () => {
  const page = await open(taken("sent"));
  assert.ok(page.button("Submit it myself here"));
  assert.match(text(page), /Did you submit it\?/);
  assert.match(text(page), /Don.t press Submit again unless the employer.s page says it failed/);
  await page.click(page.button("It didn’t go through"));
  assert.match(text(page), /can lead to applying twice/);
  assert.equal(sent(page, "submit-outcome").length, 0);
  await page.click(page.button("It didn’t go through"));
  assert.equal(sent(page, "submit-outcome")[0].init.body, JSON.stringify({ answer: "not_submitted" }));
  await page.unmount();
});

test("the unanswered question stands above the tabs once the form is closed, and yes says when you submitted", async () => {
  const page = await open(
    fill("ended", { takeOver: { connected: false, sends: "sent", blocked: null, idleSoon: false } }),
    { takeOver: "asked" },
  );
  assert.match(text(page), /What you typed is gone\./);
  assert.doesNotMatch(text(page), /What you typed is gone\. Nothing was sent\./);
  assert.equal(page.doc.body.querySelectorAll("button").filter((b) => b.textContent === "Yes, I submitted it").length, 1);
  await page.click(page.button("Yes, I submitted it"));
  assert.equal(sent(page, "submit-outcome")[0].init.body, JSON.stringify({ answer: "submitted" }));
  await page.answer(`/api/jobs/${ID}/submit-outcome`, 200, {
    ...application().job, stage: "submitted", takeOver: "submitted", submittedAt: "2026-12-26T12:10:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  });
  assert.match(text(page), /You submitted this on .+\. No confirmation email has been checked\./);
  assert.doesNotMatch(text(page), /Did you submit it\?/);
  await page.unmount();
});

test("Stop while you have the form asks first", async () => {
  const page = await open(held);
  await takeOver(page);
  await page.click(page.button("Stop and close the form"));
  assert.match(text(page), /Close this form\? What you typed is lost\./);
  assert.equal(sent(page, "fill/control").length, 0);
  await page.click(page.button("Keep it"));
  assert.doesNotMatch(text(page), /Close this form\?/);
  await page.click(page.button("Stop and close the form"));
  await page.click(page.button("Close the form"));
  assert.equal(sent(page, "fill/control")[0].init.body, JSON.stringify({ action: "stop" }));
  await page.unmount();
});

test("a take-over that failed says that nothing changed, and a blocked request and the idle limit are said", async () => {
  const page = await open(held);
  await page.click(page.button("Submit it myself"));
  const confirm = page.doc.body.querySelector('[aria-label="Submit it myself"]');
  await page.click([...confirm.querySelectorAll("button")].find((button) => button.textContent === "Submit it myself"));
  await page.answer(`/api/jobs/${ID}/fill/take-over`, 500, { code: "internal", message: "No." });
  assert.match(text(page), /Couldn.t take over\. Nothing changed\./);
  await page.unmount();

  const blocked = await open(taken("none", { blocked: "cdn.example.com", idleSoon: true }));
  assert.match(text(blocked), /AxoFlow blocked a request this form needs, to cdn\.example\.com\./);
  await blocked.unmount();
});

test("on a 390px phone the blocked request and the idle warning sit in the full-screen form", async () => {
  const page = await open(held, undefined, { width: 390 });
  const warned = taken("none", { blocked: "cdn.example.com", idleSoon: true });
  await takeOver(page, warned);
  const overlay = form(page);
  assert.match(overlay.className, /\bfull\b/);
  assert.match(overlay.textContent, /AxoFlow blocked a request this form needs, to cdn\.example\.com\./);
  assert.match(overlay.textContent, /The form closes in 5 minutes unless you do something in it\./);
  const stop = page.button("Stop and close the form");
  let behind = false;
  for (let node = stop; node !== null; node = node.parentNode) {
    if (typeof node.hasAttribute === "function" && node.hasAttribute("inert")) behind = true;
  }
  assert.ok(behind, "the Live tab behind the form is not in the keyboard order");
  await page.unmount();
});

test("the page is laid out at the picture's size, not the frame with the address bar", () => {
  const src = readFileSync(new URL("../src/features/application/TakeOver.tsx", import.meta.url), "utf8");
  assert.match(src, /querySelector\("\.bview"\)/);
});

test("the reconnecting veil is solid under reduced transparency, and the press mark still fades under reduced motion", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /prefers-reduced-transparency: reduce\)[\s\S]*?\.hands-lost\s*\{\s*background:\s*#000/);
  assert.match(css, /prefers-reduced-motion: reduce\)[\s\S]*?\.tapmark\s*\{\s*animation:\s*tapmark 200ms ease-out forwards !important/);
  assert.match(css, /\[data-reduced-motion="reduce"\] \.tapmark\s*\{\s*animation:\s*tapmark 200ms ease-out forwards !important/);
});

test("Reconnecting on the dimmed picture is not gray-on-gray in light theme", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  const shiny = readFileSync(new URL("../src/components/react-bits/ShinyText.css", import.meta.url), "utf8");
  assert.match(shiny, /var\(--ink\)/);
  assert.match(shiny, /var\(--sec\)/);
  const overlay = /\.hands-lost\s+\.shiny-text\s*\{[^}]+\}/.exec(css)?.[0] ?? "";
  assert.match(overlay, /#fff|#ffffff/i);
  assert.doesNotMatch(overlay, /var\(--ink\)|var\(--sec\)/);
});

test("on a 390px phone Did you submit it is a sheet over the live picture", async () => {
  const page = await open(held, undefined, { width: 390 });
  await takeOver(page, taken("sent"));
  const overlay = form(page);
  assert.match(overlay.className, /\bfull\b/);
  assert.ok(overlay.querySelector(".ask"), "the question sits in the full-screen view");
  assert.ok(overlay.querySelector(".bview") ?? overlay.querySelector(".browser"));
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  const sheet = /\.takeover\.full \.ask\s*\{[^}]+\}/.exec(css)?.[0] ?? "";
  assert.match(sheet, /position:\s*(absolute|fixed)/, "the question is a sheet over the picture, not a column that shrinks it");
  await page.unmount();
});

test("Reconnecting uses solid colour at least 4.5:1 over the dimmed picture in both themes", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  const lost = /\.hands-lost \{\n  position: absolute;[\s\S]*?\n\}/.exec(css)?.[0] ?? "";
  const shiny = /\.hands-lost \.shiny-text \{\n[\s\S]*?\n\}/.exec(css)?.[0] ?? "";
  const veil = /background:\s*rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*([0-9.]+)\s*\)/.exec(lost)
    ?? /background:\s*(#[0-9a-fA-F]{3,8})/.exec(lost);
  assert.match(lost, /color:\s*#fff/, "the rest of the sentence is solid white");
  assert.doesNotMatch(shiny, /rgba\(/, "ShinyText on Reconnecting has no translucent stops");
  const fill = /(?:-webkit-text-fill-color|color):\s*(#[0-9a-fA-F]{3,8})\b/.exec(shiny)?.[1];
  assert.ok(fill, "Reconnecting is a solid colour");
  const fg = hexOf(fill);
  const over = veil?.[1]?.startsWith("#")
    ? hexOf(veil[1])
    : dimmed("#ffffff", Number(veil?.[1] ?? 0));
  const dark = veil?.[1]?.startsWith("#")
    ? hexOf(veil[1])
    : dimmed("#1c1c1e", Number(veil?.[1] ?? 0));
  const lightRatio = contrast(fg, over);
  const darkRatio = contrast(fg, dark);
  assert.ok(lightRatio >= 4.5, `${fg} on a light form is ${lightRatio.toFixed(2)}:1`);
  assert.ok(darkRatio >= 4.5, `${fg} on a dark form is ${darkRatio.toFixed(2)}:1`);
});

test("at 390px the full-screen view does not clip the picture's focus ring", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  const full = css.slice(css.indexOf(".takeover.full {"));
  assert.match(full, /\.takeover\.full[\s\S]*?outline-offset:\s*-2px/, "the 2px ring is drawn inside the clipped frame");
});

test("in the full-screen view StarBorder's light follows the square frame", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.takeover\.full \.star-border__light\s*\{[^}]*border-radius:\s*0/);
});

test("on a 390px phone the full-screen bar keeps the control copy and the posting link", async () => {
  const page = await open(held, undefined, { width: 390 });
  await takeOver(page);
  const overlay = form(page);
  assert.match(overlay.className, /\bfull\b/);
  assert.match(overlay.textContent, /You.re in control/);
  assert.match(overlay.textContent, /AxoFlow has stopped/);
  assert.match(overlay.textContent, /Submit sends your application to the employer/);
  assert.match(overlay.textContent, /Shift\+Escape returns to AxoFlow/);
  assert.match(overlay.textContent, /Open the posting/);
  await page.unmount();
});

test("a reloaded job page for a shortlisted take-over keeps the Live tab and shows no Queued note", async () => {
  // After take-over of a shortlisted job, a reload of the job page: Live stays, and the page does not say Queued.
  const page = await app.mount(`/jobs/${ID}?tab=live`);
  await page.answer(`/api/jobs/${ID}`, 200, application({ takeOver: "open", applyQueue: "queued", writing: null }));
  if (page.requests.some((r) => r.url === `/api/jobs/${ID}/fill` && !r.done)) {
    await page.answer(`/api/jobs/${ID}/fill`, 200, taken());
  }
  const live = page.doc.body.querySelectorAll("div").find((d) => d.getAttribute("data-tab") === "live");
  assert.ok(live, "the Live tab stays after a reload");
  assert.ok(page.button("Submit it myself here") ?? form(page), "the form can still be operated");
  assert.doesNotMatch(
    text(page),
    /Queued\. AxoFlow can't submit applications yet, so nothing is sent\. You can take it back\./,
  );
  await page.unmount();
});

test("Shift+Escape in the phone full-screen view lands focus on a focusable AxoFlow control", async () => {
  const page = await open(held, undefined, { width: 390 });
  await takeOver(page);
  const overlay = form(page);
  assert.match(overlay.className, /\bfull\b/);
  const box = overlay.querySelector("textarea");
  assert.match(box.getAttribute("aria-label"), /Shift\+Escape/);
  await page.act(() => {
    box.focus();
    page.props(box).onKeyDown({
      key: "Escape",
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      nativeEvent: { isComposing: false },
      preventDefault() {},
    });
  });
  const focused = page.doc.activeElement;
  assert.ok(overlay.contains(focused), "focus stays in the full-screen view, not on the inert Live tab");
  assert.equal(focused.tagName, "BUTTON");
  assert.ok(focused.closest(".hands-bar"));
  assert.equal(focused.hasAttribute("inert"), false);
  await page.unmount();
});

test("after Not yet on a closed form, Did you submit it is a 44px target", async () => {
  const page = await open(
    fill("ended", { takeOver: { connected: false, sends: "sent", blocked: null, idleSoon: false } }),
    { takeOver: "asked" },
  );
  await page.click(page.button("Not yet"));
  const again = page.button("Did you submit it?");
  assert.ok(again);
  assert.ok(again.closest(".ask"), "the restore control uses the 44px ask buttons");
  await page.unmount();
});

test("a held finished form offers Submit it myself and not Fill again", async () => {
  const page = await open(fill("done", {
    verdict: "approved",
    canTakeOver: true,
    heldUntil: "2026-12-26T12:30:00.000Z",
  }));
  assert.ok(page.button("Submit it myself"));
  assert.equal(page.button("Fill again"), undefined);
  await page.unmount();
});

test("StarBorder holds still while the form is reconnecting", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.takeover:has\(\.hands-lost\) \.star-border__light::before\s*\{[^}]*animation:\s*none/);
});

test("the phone full-screen view and its menu clear the home indicator", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.takeover\.full\s*\{[^}]*padding-bottom:\s*env\(safe-area-inset-bottom\)/);
  assert.match(css, /\.takeover\.full \.hands-menu\s*\{[^}]*bottom:\s*calc\(8px \+ env\(safe-area-inset-bottom\)\)/);
});

test("Fill again is offered after a take-over closed with nothing sent", async () => {
  const page = await open({
    ...fill("ended", {
      takeOver: { connected: false, sends: "none", blocked: null, idleSoon: false },
      reason: "parked",
    }),
    offer: "not_applied",
  });
  assert.match(text(page), /What you typed is gone/);
  assert.match(text(page), /Nothing was sent/);
  assert.ok(page.button("Fill again"));
  await page.unmount();
});

test("Fill again is offered after you say it did not go through", async () => {
  const page = await open({
    ...fill("ended", { takeOver: { connected: false, sends: "sent", blocked: null, idleSoon: false } }),
    offer: "not_applied",
  }, { takeOver: "not_submitted" });
  assert.ok(page.button("Fill again"));
  assert.equal(page.button("Yes, I submitted it"), undefined);
  await page.unmount();
});

function srgb(channel) {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function lum(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * srgb((n >> 16) & 255) + 0.7152 * srgb((n >> 8) & 255) + 0.0722 * srgb(n & 255);
}

function contrast(a, b) {
  const [hi, lo] = lum(a) >= lum(b) ? [lum(a), lum(b)] : [lum(b), lum(a)];
  return (hi + 0.05) / (lo + 0.05);
}

function hexOf(value) {
  const hex = value.length === 4
    ? `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`
    : value;
  return hex.toLowerCase();
}

function dimmed(picture, alpha) {
  const n = Number.parseInt(picture.slice(1), 16);
  const keep = 1 - alpha;
  const ch = (shift) => Math.round(((n >> shift) & 255) * keep);
  return `#${[ch(16), ch(8), ch(0)].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

test("the live-fill and fill-whole-form docs no longer say that nothing can be submitted", () => {
  const root = new URL("../../../", import.meta.url);
  const roadmap = readFileSync(new URL("docs/roadmap.md", root), "utf8");
  const liveFill = readFileSync(new URL("docs/adr/0062-live-filling.md", root), "utf8");
  const whole = readFileSync(new URL("docs/adr/0064-fill-the-whole-form.md", root), "utf8");
  assert.doesNotMatch(roadmap, /Nothing can be submitted/);
  assert.doesNotMatch(liveFill.split("\n", 1)[0], /nothing can submit/i);
  assert.doesNotMatch(liveFill, /^## Nothing can be submitted/m);
  assert.doesNotMatch(whole, /nothing still submits/);
});

test("the sample build holds no take-over and no request for one", async () => {
  const samples = await createApp({ samples: true });
  const page = await samples.mount(`/jobs/${ID}?tab=live`);
  assert.equal(page.button("Submit it myself"), undefined);
  assert.equal(page.requests.length, 0);
  await page.unmount();
  await samples.close();
});

test("a point on the shown picture is the point of the page it shows", () => {
  const box = { left: 10, top: 20, width: 640, height: 400 };
  const picture = { width: 1280, height: 800 };
  assert.deepEqual(pagePoint({ x: 330, y: 220 }, box, picture), { x: 640, y: 400 });
  assert.deepEqual(pagePoint({ x: 0, y: 999 }, box, picture), { x: 0, y: 799 });
  assert.equal(pagePoint({ x: 1, y: 1 }, box, { width: 0, height: 0 }), null);
  assert.deepEqual(screenSize(200, 5_000), { width: 320, height: 1_600 });
  assert.ok(inBox({ x: 5, y: 5 }, [{ x: 0, y: 0, width: 10, height: 10 }]));
  assert.ok(!inBox({ x: 11, y: 5 }, [{ x: 0, y: 0, width: 10, height: 10 }]));
});

test("every key goes to the page but Shift+Escape, and the text box reports what was typed", () => {
  const key = (name, more = {}) => keyOf({ key: name, shiftKey: false, ctrlKey: false, metaKey: false, ...more });
  assert.equal(key("Escape", { shiftKey: true }), "leave");
  assert.deepEqual(key("Escape"), { kind: "key", key: "Escape", shift: false, ctrl: false });
  assert.deepEqual(key("Tab", { shiftKey: true }), { kind: "key", key: "Tab", shift: true, ctrl: false });
  assert.deepEqual(key("a", { metaKey: true }), { kind: "key", key: "a", shift: false, ctrl: true });
  assert.equal(key("a"), undefined);
  assert.equal(key("v", { ctrlKey: true }), undefined, "paste is left to the text box");
  assert.equal(key("w", { ctrlKey: true }), undefined);
});

test("a mouse drags, a finger that stays presses, and one that moves scrolls", () => {
  const mouse = createPointer();
  assert.deepEqual(mouse.down({ x: 1, y: 1 }, false), [{ kind: "down", x: 1, y: 1 }]);
  assert.deepEqual(mouse.move({ x: 2, y: 3 }), [{ kind: "move", x: 2, y: 3 }]);
  assert.deepEqual(mouse.up({ x: 2, y: 3 }).events, [{ kind: "up", x: 2, y: 3 }]);
  assert.deepEqual(mouse.move({ x: 9, y: 9 }), [], "nothing without a button");

  const finger = createPointer();
  assert.deepEqual(finger.down({ x: 50, y: 200 }, true), []);
  assert.deepEqual(finger.move({ x: 52, y: 203 }), []);
  assert.deepEqual(finger.up({ x: 52, y: 203 }), {
    events: [{ kind: "down", x: 50, y: 200 }, { kind: "up", x: 50, y: 200 }], pressed: true,
  });
  finger.down({ x: 50, y: 200 }, true);
  assert.deepEqual(finger.move({ x: 50, y: 150 }), [{ kind: "wheel", x: 50, y: 200, dx: 0, dy: 50 }]);
  assert.deepEqual(finger.up({ x: 50, y: 150 }), { events: [], pressed: false });
});

test("input is sent once, in order, one request at a time, and what failed to send is not sent later", async () => {
  const batches = [];
  const answers = [];
  const sender = createSender((batch) => new Promise((resolve) => {
    batches.push(batch);
    answers.push(resolve);
  }));
  const seen = { width: 390, height: 700 };
  const settle = () => new Promise((resolve) => { setImmediate(resolve); });
  sender.push([{ kind: "text", text: "a" }], seen);
  sender.push([{ kind: "text", text: "b" }], seen);
  sender.push([{ kind: "text", text: "c" }], seen);
  assert.equal(batches.length, 1, "one in flight");
  answers[0](true);
  await settle();
  assert.deepEqual(batches[1], { seq: 2, seen, events: [{ kind: "text", text: "bc" }] });
  sender.push([{ kind: "text", text: "typed while away" }], seen);
  answers[1](false);
  await settle();
  assert.equal(batches.length, 2, "what waited is dropped");
  sender.push([{ kind: "key", key: "Tab", shift: false, ctrl: false }], seen);
  assert.equal(batches[2].seq, 3);
  answers[2](true);
});

test("after yes, Apply and Take back are not offered even if the job still says it can be added", async () => {
  const page = await open(
    fill("ended", { takeOver: { connected: false, sends: "sent", blocked: null, idleSoon: false } }),
    { takeOver: "asked", applyQueue: "started" },
  );
  await page.click(page.button("Yes, I submitted it"));
  await page.answer(`/api/jobs/${ID}/submit-outcome`, 200, {
    ...application().job,
    stage: "submitted",
    takeOver: "submitted",
    applyQueue: "can_add",
    submittedAt: "2026-12-26T12:10:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  });
  const names = page.doc.body.querySelectorAll("button").map((button) => button.textContent);
  assert.equal(names.includes("Apply"), false);
  assert.equal(names.includes("Take back"), false);
  await page.unmount();
});

test("Close the form and Keep it are 44px targets", async () => {
  const page = await open(held);
  await takeOver(page);
  await page.click(page.button("Stop and close the form"));
  assert.ok(page.button("Close the form"));
  assert.ok(page.button("Keep it"));
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.note\.warn \.btn[^{]*\{[^}]*min-height:\s*44px/);
  await page.unmount();
});

test("Shift+Escape lands on a control whose name says Shift+Escape", async () => {
  const page = await open(held, undefined, { width: 390 });
  await takeOver(page);
  const home = form(page).querySelector("[data-focus-home]");
  assert.match(home.getAttribute("aria-label") ?? home.textContent, /Shift\+Escape/);
  await page.unmount();
});

test("a taken-over Home card shows the status once, the take-over link, and no Apply or Take back", async () => {
  for (const [takeOver, link] of [["open", "You took over the form"], ["asked", "Did you submit it?"]]) {
    const page = await app.mount("/");
    await page.answer("/api/jobs", 200, {
      ...jobsSample,
      jobs: [{
        ...applicationFound.job,
        id: "1",
        company: "acme",
        title: "Backend Engineer",
        platform: "greenhouse",
        stage: "shortlisted",
        applyQueue: "started",
        writing: null,
        takeOver,
      }],
    });
    if (page.requests.some((request) => request.url === "/api/fills" && !request.done)) {
      await page.answer("/api/fills", 200, { fills: [] });
    }
    const card = page.doc.body.querySelector("a[data-job]")?.closest("article");
    assert.ok(card, takeOver);
    assert.equal(card.querySelector(".jc-h").querySelectorAll(".chip").length, 1, "the status is in the header once");
    assert.equal(card.querySelector(".jc-f").querySelectorAll(".chip").length, 0, "the footer does not repeat the status");
    assert.equal(card.querySelector(".jc-f").querySelector("a")?.textContent, link);
    assert.equal(card.querySelector("button"), null);
    assert.equal([...card.querySelectorAll("button, a")].some((node) => /^(Apply|Take back)$/.test(node.textContent)), false);
    await page.unmount();
  }
});

test("Filling now says who has the form, and a question counts as needing you", () => {
  const row = { jobId: "1", state: "taken_over", startedAt: "a", verdict: "needs_you", question: false, connected: true };
  assert.equal(rowText(row), "You’re in control");
  assert.equal(rowText({ ...row, connected: false }), "Held for you");
  assert.equal(needsYou(row), false);
  const asked = { ...row, question: true };
  assert.equal(rowText(asked), "Did you submit it?");
  assert.equal(needsYou(asked), true);
  assert.deepEqual(alertsBetween([row], [asked]).map((alert) => alert.kind), ["needs-you"]);
  assert.deepEqual(alertsBetween([asked], [asked]), []);
});
