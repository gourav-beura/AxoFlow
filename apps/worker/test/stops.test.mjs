// What stops the typing: a CAPTCHA, an unknown page, and a page that does not load. Nothing is sent to a CAPTCHA frame.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { captchaFrame, fixtures, page, planned, startWorker, statusOf, until } from "./support.mjs";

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

const RESPONSE = `<textarea name="g-recaptcha-response" style="display:none"></textarea>`;
const touched = () => site.requests.filter((request) => request.url.includes("/touched"));
const stop = (id) => run.call("DELETE", `/fills/${id}`, { reason: "stopped" });
const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

describe("a CAPTCHA", () => {
  it("ac7: before the form stops the typing, and goes on by itself once solved", async () => {
    const id = await planned(run, site.address("before", (port) => page(captchaFrame(port) + RESPONSE)));
    await run.reaches(id, "needs_you", "captcha");
    await pause(400);
    assert.equal((await run.boxes(id)).first_name, "", "nothing is typed");
    await run.page(id).evaluate(() => {
      document.querySelector('[name="g-recaptcha-response"]').value = "solved-token";
    });
    const report = await run.reaches(id, "done");
    assert.equal(statusOf(report, "email"), "filled");
    assert.ok(!JSON.stringify(report).includes("solved-token"));
    assert.deepEqual(touched(), []);
    await stop(id);
  });

  it("ac7: during filling stops before the next field, and carry on fills the rest without touching it", async () => {
    const extra = (port) => `<script>document.getElementById("first_name").addEventListener("input", () => {
      if (!document.querySelector("iframe")) document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(captchaFrame(port))});
    });</script>`;
    const id = await planned(run, site.address("during", (port) => page(extra(port))));
    await run.reaches(id, "needs_you", "captcha");
    const held = await run.boxes(id);
    assert.equal(held.first_name, "Zoë");
    assert.equal(held.email, "");
    assert.equal((await run.call("POST", `/fills/${id}/control`, { action: "carry_on" })).status, 200);
    await run.reaches(id, "done");
    assert.equal((await run.boxes(id)).email, "zoe@example.com");
    assert.deepEqual(touched(), []);
    await stop(id);
  });

  // The page's blocks are not put on the CAPTCHA's own frame: a person has to be able to solve it.
  it("ac7: a CAPTCHA frame of another site runs its script, reaches its site and may open a window", async () => {
    const host = `http://captcha.test:${site.port}`;
    const script = `<!doctype html><title>Check</title><script>
      (async () => {
        await fetch("/frame-got");
        await fetch("/recaptcha/frame-posted", { method: "POST", body: "solving" });
        const opened = window.open("/frame-window");
        await fetch("/frame-went-on?opened=" + (opened !== null));
        await new Promise((done) => setTimeout(done, 500));
        await fetch("/frame-window-state?closed=" + (opened?.closed === true));
      })();
    </script>`;
    const source = site.address("solving", script).replace("form.test", "captcha.test");
    const from = site.requests.length;
    const id = await planned(run, site.address("solved-in-frame", page(`<iframe src="${source}" style="width:300px;height:80px"></iframe>`)));
    const seen = () => site.requests.slice(from).map((request) => request.url);
    await until(() => seen().includes(`${host}/frame-went-on?opened=true`), "the frame's script");
    // The window was opened, and it is closed while still held, so it never loads and the frame sees it closed. A window
    // let go would load here, and one only detached would not be closed.
    await until(() => seen().includes(`${host}/frame-window-state?closed=true`), "the window to be closed");
    assert.ok(!seen().includes(`${host}/frame-window`), "the window the frame opened was loaded");
    assert.ok(seen().includes(`${host}/frame-got`));
    assert.ok(seen().includes(`${host}/recaptcha/frame-posted`));
    await stop(id);
  });

  it("ac7: a full-page CAPTCHA with something in it stops the typing", async () => {
    const covering = (port) =>
      `<div style="position:fixed;inset:0">${captchaFrame(port, "width:100%;height:100%")}</div>`;
    const id = await planned(run, site.address("covering", (port) => page(covering(port))));
    await run.reaches(id, "needs_you", "captcha");
    await stop(id);
  });

  it("ac7: a full-page layer that is empty and see-through stops nothing", async () => {
    const empty = (port) =>
      `<div style="position:fixed;inset:0;pointer-events:none">${captchaFrame(port, "width:100%;height:100%", "?empty")}</div>`;
    const id = await planned(run, site.address("empty-layer", (port) => page(empty(port))));
    await run.reaches(id, "done");
    await stop(id);
  });

  it("ac7: a badge, a hidden frame, one outside the page and a transparent layer stop nothing", async () => {
    const harmless = (port) =>
      captchaFrame(port, "", "?size=invisible") +
      `<div style="visibility:hidden">${captchaFrame(port)}</div>` +
      `<div style="position:absolute;top:-10000px">${captchaFrame(port)}</div>` +
      `<div style="opacity:0;position:fixed;inset:0;pointer-events:none">${captchaFrame(port, "width:100%;height:100%")}</div>` +
      captchaFrame(port, "width:100px;height:40px");
    const id = await planned(run, site.address("badges", (port) => page(harmless(port))));
    await run.reaches(id, "done");
    await stop(id);
  });
});

describe("a page that is not the form", () => {
  it("ac8: an unknown page stays open, and reading it again fills the form that has appeared", async () => {
    const id = await run.start(site.address("later", "<!doctype html><title>Wait</title><p>One moment</p>"));
    await run.reaches(id, "needs_you", "unknown_page");
    assert.equal((await run.call("GET", `/fills/${id}/frame?after=0`)).status, 200);
    await run.page(id).evaluate(() => {
      document.body.innerHTML = '<label>Email<input id="email" type="email"></label>';
    });
    await run.call("POST", `/fills/${id}/control`, { action: "carry_on" });
    const report = await until(async () => {
      const now = await run.report(id);
      return now.formVersion === 1 ? now : null;
    }, "the second reading");
    assert.equal(report.fields[0].domId, "email");
    await stop(id);
  });

  it("ac8: a check served with 403 or 429 stays open for the person, and is not loaded again", async () => {
    const asked = (name) => site.requests.filter((request) => request.url.includes(`for=${name}&`)).length;
    const served = (status, body) => ({ status, headers: { "Content-Type": "text/html; charset=utf-8" }, body });
    const cases = [
      ["refused-captcha", (port) => served(403, `<!doctype html><title>Check</title>${captchaFrame(port)}`), "captcha"],
      ["refused-503", (port) => served(503, `<!doctype html><title>Check</title>${captchaFrame(port)}`), "captcha"],
      [
        "refused-frame",
        served(429, '<!doctype html><title>Check</title><iframe src="http://client.arkoselabs.test/x" style="width:400px;height:200px"></iframe>'),
        "check_blocked",
      ],
      // The check is a script from a known check host, which is turned away, so no frame appears.
      ["refused-script", served(403, '<!doctype html><title>Check</title><script src="http://ct.captcha-delivery.test/c.js"></script>'), "check_blocked"],
      ["refused-plain", served(403, "<!doctype html><title>No</title><p>Access denied"), "unknown_page"],
    ];
    for (const [name, body, reason] of cases) {
      const id = await run.start(site.address(name, body));
      await run.reaches(id, "needs_you", reason);
      assert.equal(asked(name), 1, name);
      assert.equal((await run.call("GET", `/fills/${id}/frame?after=0`)).status, 200, name);
      await stop(id);
    }
  });

  it("ac8: a check from a host off the list is check_blocked, as a frame or a redirect", async () => {
    const framed = await run.start(
      site.address("framed", '<!doctype html><title>Check</title><iframe src="http://client.arkoselabs.test/x" style="width:400px;height:200px"></iframe>'),
    );
    await run.reaches(framed, "needs_you", "check_blocked");
    await stop(framed);
    const sent = await run.start(site.address("sent", { status: 302, headers: { Location: "http://geo.captcha-delivery.test/x" } }));
    await run.reaches(sent, "needs_you", "check_blocked");
    await stop(sent);
  });

  it("ac13: a page that does not load, a closed posting and a browser that cannot start say so", async () => {
    const down = await run.start(site.address("down", { status: 503 }));
    await run.reaches(down, "ended", "not_open");
    assert.equal(site.requests.filter((request) => request.url.includes("for=down")).length, 3, "two retries");
    const gone = await run.start(
      site.address("gone", { status: 302, headers: { Location: "/embed/job_board?for=gone&error=true" } }),
    );
    await run.reaches(gone, "ended", "closed");
    // Playwright refuses a positional argument, so no browser starts.
    const broken = await startWorker({ args: ["not-a-flag"] });
    try {
      const id = await broken.start(site.address("basic", page()));
      await broken.reaches(id, "ended", "browser_unavailable");
    } finally {
      await broken.close();
    }
  });
});
