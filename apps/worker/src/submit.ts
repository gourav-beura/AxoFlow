// The only code that clicks Submit (docs/adr/0079-delegated-submit-click.md). Filling code does not import this file,
// and `choose.ts` still never clicks Submit. One click, never a retry. Nothing here is logged.

import type { Fill } from "./fill.ts";

export interface ClickOutcome {
  clicked: boolean;
  sends: "none" | "sent" | "failed";
  provedUnsent: boolean;
  code: boolean;
  captcha: boolean;
}

/**
 * Clicks the one Submit control of a held form, once. The caller has already saved `submitting` and lifted this browser.
 * A missing page, zero or several Submit controls, or a click that throws leaves `clicked` false and does not try again.
 */
export async function clickSubmit(fill: Fill): Promise<ClickOutcome> {
  const empty: ClickOutcome = {
    clicked: false,
    sends: fill.sends(),
    provedUnsent: fill.sends() === "none",
    code: false,
    captcha: false,
  };
  if (!fill.readyToClick()) return empty;
  const page = fill.clickPage();
  if (page === null) return empty;
  try {
    const handles = await page.$$("button, input[type=submit], input[type=button]");
    const matches = [];
    for (const handle of handles) {
      const ok = await handle.evaluate((node) => {
        const el = node as HTMLButtonElement | HTMLInputElement;
        if (el.disabled) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return false;
        const text = `${el.getAttribute("type") ?? ""} ${el.textContent} ${"value" in el ? el.value : ""}`.toLowerCase();
        if (el.getAttribute("type") === "submit") return true;
        return /\bsubmit\b/.test(text) && el.tagName !== "A";
      });
      if (ok) matches.push(handle);
    }
    if (matches.length !== 1) return empty;
    const target = matches[0];
    if (target === undefined) return empty;
    fill.markClicked();
    await target.click({ timeout: fill.clickLimit() });
    await fill.afterClick();
    const captcha = await fill.captchaShowing();
    const code = await fill.codeShowing();
    const sends = fill.sends();
    return {
      clicked: true,
      sends,
      provedUnsent: sends === "none",
      code,
      captcha,
    };
  } catch {
    const sends = fill.sends();
    return {
      clicked: fill.alreadyClicked(),
      sends,
      provedUnsent: sends === "none",
      code: false,
      captcha: await fill.captchaShowing().catch(() => false),
    };
  }
}
