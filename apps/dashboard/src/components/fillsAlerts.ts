// The sound, the notification and the page title that tell the person about their fills. The choice is kept in this
// browser. The tone is made here, so there is no sound file.
import type { Alert } from "./fills.ts";

const KEY = "axoflow-alerts";

export type AlertsChoice = "off" | "on" | "refused";

export const NOTICES: { readonly [kind in Alert["kind"]]: { readonly title: string; readonly mark: string } } = {
  "needs-you": { title: "AxoFlow: a form needs you", mark: "Needs you" },
  finished: { title: "AxoFlow: filling has finished", mark: "Finished" },
};

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

function keep(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, "on");
    else localStorage.removeItem(KEY);
  } catch {
    // The choice then lasts as long as the page.
  }
}

let on: boolean | undefined;
let sound: AudioContext | undefined;
const listeners = new Set<() => void>();

const permission = (): string => (typeof Notification === "undefined" ? "denied" : Notification.permission);

export function alertsChoice(): AlertsChoice {
  on ??= stored();
  if (!on) return "off";
  return permission() === "denied" ? "refused" : "on";
}

export function subscribeAlerts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// A browser lets a page make sound only after a press, so this is called from one.
export function readySound(): void {
  if (!(on ??= stored()) || typeof AudioContext === "undefined") return;
  sound ??= new AudioContext();
  void sound.resume();
}

// From the switch's press. Turning it on asks the browser for permission.
export async function chooseAlerts(wanted: boolean): Promise<void> {
  on = wanted;
  keep(wanted);
  readySound();
  for (const listener of listeners) listener();
  if (wanted && permission() === "default") {
    await Notification.requestPermission();
    for (const listener of listeners) listener();
  }
}

// One short, soft tone.
function tone(): void {
  if (sound === undefined || sound.state !== "running") return;
  const start = sound.currentTime;
  const oscillator = sound.createOscillator();
  const gain = sound.createGain();
  oscillator.frequency.value = 660;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
  oscillator.connect(gain).connect(sound.destination);
  oscillator.start(start);
  oscillator.stop(start + 0.32);
}

// The tone and the notification, when the switch is on. `open` shows the page the notification is about.
export function announce(alert: Alert, open: (path: string) => void): void {
  if (!(on ??= stored())) return;
  tone();
  if (permission() !== "granted") return;
  const path = alert.kind === "needs-you" ? `/jobs/${encodeURIComponent(alert.row.jobId)}?tab=live` : "/";
  // The tag makes a second tab replace the notification rather than add one.
  const tag = alert.kind === "needs-you" ? `fill-${alert.row.jobId}-${alert.row.startedAt}` : "fill-finished";
  try {
    const notification = new Notification(NOTICES[alert.kind].title, { tag });
    notification.onclick = () => {
      window.focus();
      open(path);
      notification.close();
    };
  } catch {
    // Some browsers allow notifications from a worker only. The tone and the title still say it.
  }
}

// Puts `mark` before the page title until the person looks at the page, whatever sets the title meanwhile.
export function markTitle(mark: string): void {
  clearMark();
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  const prefix = `${mark} · `;
  const apply = (): void => {
    if (!document.title.startsWith(prefix)) document.title = prefix + document.title;
  };
  apply();
  const element = document.querySelector("title");
  const observer = new MutationObserver(apply);
  if (element !== null) observer.observe(element, { childList: true });
  const looked = (): void => {
    if (document.visibilityState === "visible") clearMark();
  };
  window.addEventListener("focus", looked);
  window.addEventListener("pointerdown", looked);
  document.addEventListener("visibilitychange", looked);
  unmark = () => {
    observer.disconnect();
    window.removeEventListener("focus", looked);
    window.removeEventListener("pointerdown", looked);
    document.removeEventListener("visibilitychange", looked);
    if (document.title.startsWith(prefix)) document.title = document.title.slice(prefix.length);
  };
}

let unmark: (() => void) | undefined;

export function clearMark(): void {
  unmark?.();
  unmark = undefined;
}
