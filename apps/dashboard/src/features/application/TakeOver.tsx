// The form in your hands (docs/adr/0065-take-over.md): the employer's page, live, taking your mouse, touch and keys. On a
// phone or a narrow window it fills the screen as its own view. What you type and the file you choose go to the server
// and are kept nowhere here.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { renewControl, sendFile, sendInput, takeOver, type HandsFailure } from "../../api/client.ts";
import type { Fill, FormInput, InputEvent } from "../../api/types.ts";
import { kickFills } from "../../components/fills.ts";
import { ShinyText } from "../../components/react-bits/ShinyText.tsx";
import { StarBorder } from "../../components/react-bits/StarBorder.tsx";
import { LivePicture } from "./LivePicture.tsx";
import { createPointer, createSender, inBox, keyOf, pagePoint, screenSize, wheel, type Size } from "./takeOverInput.ts";

const RENEW_MS = 5_000;
const RESIZE_MS = 300;
const MAX_FILE = 5 * 1024 * 1024;
const NARROW = "(max-width: 899px)";
const NOTHING: FormInput = { boxes: [], menu: null, file: null };

const media = (query: string): MediaQueryList | undefined =>
  typeof window.matchMedia === "function" ? window.matchMedia(query) : undefined;

function useNarrow(): boolean {
  return useSyncExternalStore(
    (run) => {
      const list = media(NARROW);
      list?.addEventListener("change", run);
      return () => { list?.removeEventListener("change", run); };
    },
    () => media(NARROW)?.matches ?? false,
    () => false,
  );
}

function subscribeVisibility(run: () => void): () => void {
  document.addEventListener("visibilitychange", run);
  return () => { document.removeEventListener("visibilitychange", run); };
}

// The screen the employer's page is laid out for, from the width it will be shown at.
function screenFor(width: number | undefined): Size {
  const tall = window.innerHeight || 800;
  if (media(NARROW)?.matches === true) return screenSize(window.innerWidth || 390, tall - 120);
  return screenSize(width === undefined || width === 0 ? 1_280 : width, Math.min(900, Math.max(500, tall - 220)));
}

export type Hands = {
  // Set while this device has the form.
  readonly control: string | undefined;
  readonly input: FormInput;
  readonly taking: boolean;
  // Why the last take-over did not happen, or why this device lost the form.
  readonly lost: "moved" | "changed" | "failed" | undefined;
  readonly take: (width: number | undefined) => void;
  readonly seen: (input: FormInput) => void;
  readonly lose: (why: "moved" | "changed") => void;
};

export function useTakeOver(
  jobId: string,
  live: { readonly reload: () => void; readonly show: (fill: Fill) => void },
): Hands {
  const { reload, show } = live;
  const [control, setControl] = useState<string>();
  const [input, setInput] = useState<FormInput>(NOTHING);
  const [taking, setTaking] = useState(false);
  const [lost, setLost] = useState<Hands["lost"]>();
  const navigate = useNavigate();
  const location = useLocation();

  async function take(width: number | undefined): Promise<void> {
    setTaking(true);
    setLost(undefined);
    const outcome = await takeOver(jobId, screenFor(width), { signal: new AbortController().signal });
    setTaking(false);
    if (outcome.ok) {
      setControl(outcome.value.control);
      setInput(outcome.value.input);
      show(outcome.value.fill);
      // Its own view on a phone, as an ordinary history entry: Back leaves it, and the form stays held.
      if (media(NARROW)?.matches === true) openView(navigate, location);
    } else {
      setLost(outcome.failure === "changed" ? "changed" : "failed");
    }
    reload();
    kickFills();
  }

  return {
    control,
    input,
    taking,
    lost,
    take: (width) => {
      if (!taking) void take(width);
    },
    seen: setInput,
    lose: (why) => {
      setControl(undefined);
      setInput(NOTHING);
      setLost(why);
      reload();
    },
  };
}

type Here = ReturnType<typeof useLocation>;

const inView = (location: Here): boolean => (location.state as { readonly formView?: boolean } | null)?.formView === true;

function openView(navigate: ReturnType<typeof useNavigate>, location: Here): void {
  void navigate(
    { pathname: location.pathname, search: location.search },
    { state: { ...(location.state as object | null), formView: true }, preventScrollReset: true },
  );
}

async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 32_768) binary += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(binary);
}

// The view grows from where the frame was and returns to it. It starts from what is on screen now, so it can be
// interrupted. With reduced motion it cross-fades.
function useGrow(full: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<DOMRect>(undefined);
  const was = useRef(full);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const changed = was.current !== full;
    was.current = full;
    if (typeof element.animate !== "function") return;
    const flying = typeof element.getAnimations === "function" && element.getAnimations().length > 0;
    // A flight still running starts from the box on screen. The first open starts from the frame's last box.
    const from = flying ? element.getBoundingClientRect() : (last.current ?? element.getBoundingClientRect());
    if (typeof element.getAnimations === "function") {
      for (const animation of element.getAnimations()) animation.cancel();
    }
    const to = element.getBoundingClientRect();
    last.current = to;
    if (!changed || from.width === 0 || from.height === 0 || to.width === 0 || to.height === 0) return;
    const still = media("(prefers-reduced-motion: reduce)")?.matches === true;
    element.animate(
      still
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [
            {
              transformOrigin: "top left",
              transform: `translate(${String(from.left - to.left)}px, ${String(from.top - to.top)}px) scale(${String(from.width / to.width)}, ${String(from.height / to.height)})`,
            },
            { transformOrigin: "top left", transform: "none" },
          ],
      { duration: still ? 200 : 350, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  });
  return ref;
}

// In the full view, the part of the screen that the phone's keyboard does not cover.
function useCoveredHeight(viewRef: React.RefObject<HTMLDivElement | null>, full: boolean): void {
  useEffect(() => {
    // Not in every browser.
    const view = (window as { readonly visualViewport?: VisualViewport | null }).visualViewport;
    const node = viewRef.current;
    if (!full || !view || node === null) return undefined;
    const fit = (): void => {
      node.style.height = `${String(view.height)}px`;
      node.style.top = `${String(view.offsetTop)}px`;
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      node.style.height = "";
      node.style.top = "";
    };
  }, [viewRef, full]);
}

export function TakeOverView({
  jobId,
  host,
  postingUrl,
  shown,
  hands,
  notices,
  question,
  submitLocked = false,
}: {
  readonly jobId: string;
  readonly host: string | null;
  readonly postingUrl: string;
  // Whether the Live tab is the one chosen. The connection is renewed only then, and while the page is visible.
  readonly shown: boolean;
  readonly hands: Hands & { readonly control: string };
  // A blocked request and the idle warning, in this view so a full-screen phone form does not hide them.
  readonly notices: ReactNode;
  // "Did you submit it?", below the frame, and on a phone as a sheet over it.
  readonly question: ReactNode;
  // Shared control keeps Submit locked, so the take-over submit line is left out.
  readonly submitLocked?: boolean;
}) {
  const { control, input } = hands;
  const narrow = useNarrow();
  const location = useLocation();
  const navigate = useNavigate();
  const full = narrow && inView(location);
  const visible = useSyncExternalStore(subscribeVisibility, () => document.visibilityState === "visible", () => true);
  const watching = shown && visible;
  const [offline, setOffline] = useState(false);
  const [message, setMessage] = useState<string>();
  const [mark, setMark] = useState<{ readonly x: number; readonly y: number; readonly turn: number }>();
  const [closed, setClosed] = useState<string>();
  const [picked, setPicked] = useState<readonly number[]>();
  const root = useGrow(full);
  const surface = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  useCoveredHeight(root, full);

  // The rest of the Live tab, and the page around it, stay out of Tab and reader order while this view covers them.
  useEffect(() => {
    const node = root.current;
    if (!full || node === null) return undefined;
    const hidden: Element[] = [];
    for (let current: Node | null = node; current.parentNode !== null; current = current.parentNode) {
      for (const child of [...current.parentNode.childNodes]) {
        if (child === current || child.nodeType !== 1) continue;
        const element = child as Element;
        if (element.hasAttribute("inert")) continue;
        element.setAttribute("inert", "");
        hidden.push(element);
      }
    }
    return () => {
      for (const element of hidden) element.removeAttribute("inert");
    };
  }, [full, root]);

  const latest = useRef(hands);
  useLayoutEffect(() => { latest.current = hands; });
  const [pointer] = useState(createPointer);
  const [sender] = useState(() => createSender(async ({ seq, seen, events }) => {
    const { control: held } = latest.current;
    const outcome = await sendInput(jobId, { control: held, seq, seen, events }, { signal: new AbortController().signal });
    if (outcome.ok) {
      latest.current.seen(outcome.value.input);
      return true;
    }
    lost(outcome.failure);
    return false;
  }));

  function lost(failure: HandsFailure): void {
    if (failure === "moved" || failure === "changed") latest.current.lose(failure);
    // A lapsed or unanswered connection: the next renewal says when it is back.
    else if (failure !== "invalid") setOffline(true);
  }

  useEffect(() => {
    if (!watching) return undefined;
    const abort = new AbortController();
    let timer: number | undefined;
    async function renew(): Promise<void> {
      const outcome = await renewControl(jobId, control, { signal: abort.signal });
      if (abort.signal.aborted) return;
      if (outcome.ok) {
        setOffline(false);
        latest.current.seen(outcome.value.input);
      } else {
        // What was not sent is not sent later.
        sender.drop();
        lost(outcome.failure);
      }
      timer = window.setTimeout(() => { void renew(); }, RENEW_MS);
    }
    void renew();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
    // `lost` reads only refs and setters.
  }, [jobId, control, watching, sender]);

  const picture = (): HTMLImageElement | null => surface.current?.querySelector("img") ?? null;

  function seenNow(): Size | undefined {
    const image = picture();
    return image === null || image.naturalWidth === 0
      ? undefined
      : { width: image.naturalWidth, height: image.naturalHeight };
  }

  // Each batch names the size of the picture that was looked at, so the same object is kept while the size is the same.
  const sizeSeen = useRef<Size>(undefined);
  function push(events: readonly InputEvent[], size = seenNow()): void {
    if (offline || size === undefined || events.length === 0) return;
    const before = sizeSeen.current;
    const same = before !== undefined && before.width === size.width && before.height === size.height;
    const seen = same ? before : size;
    sizeSeen.current = seen;
    sender.push(events, seen);
  }
  const pushed = useRef(push);
  useLayoutEffect(() => { pushed.current = push; });

  // The page is laid out at the picture's size, not the frame that holds the address bar.
  useEffect(() => {
    const node = surface.current?.querySelector(".bview") ?? surface.current;
    if (node === null || typeof ResizeObserver === "undefined") return undefined;
    let timer: number | undefined;
    let sent = "";
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (node.clientWidth === 0 || node.clientHeight === 0) return;
        const size = screenSize(node.clientWidth, node.clientHeight);
        const key = `${String(size.width)}x${String(size.height)}`;
        if (key === sent) return;
        sent = key;
        pushed.current([{ kind: "resize", ...size }], size);
      }, RESIZE_MS);
    });
    observer.observe(node);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  // The wheel scrolls the employer's page, not this one, and Android's keyboard deletes without a key press.
  useEffect(() => {
    const node = surface.current;
    const box = keys.current;
    if (node === null || box === null) return undefined;
    const scrolled = (event: WheelEvent): void => {
      const image = node.querySelector("img");
      if (image === null || event.target !== image) return;
      event.preventDefault();
      const at = pagePoint({ x: event.clientX, y: event.clientY }, image.getBoundingClientRect(),
        { width: image.naturalWidth, height: image.naturalHeight });
      const unit = event.deltaMode === 1 ? 40 : 1;
      if (at !== null) pushed.current([wheel(at, event.deltaX * unit, event.deltaY * unit)]);
    };
    const edited = (event: globalThis.InputEvent): void => {
      const key = event.inputType === "deleteContentBackward"
        ? "Backspace"
        : event.inputType === "insertLineBreak" ? "Enter" : undefined;
      if (key === undefined) return;
      event.preventDefault();
      pushed.current([{ kind: "key", key, shift: false, ctrl: false }]);
    };
    node.addEventListener("wheel", scrolled, { passive: false });
    box.addEventListener("beforeinput", edited);
    return () => {
      node.removeEventListener("wheel", scrolled);
      box.removeEventListener("beforeinput", edited);
    };
  }, []);

  const pointOf = (event: PointerEvent<HTMLImageElement>) => pagePoint(
    { x: event.clientX, y: event.clientY },
    event.currentTarget.getBoundingClientRect(),
    { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight },
  );

  const touched = {
    draggable: false,
    onContextMenu: (event: React.MouseEvent) => { event.preventDefault(); },
    onPointerDown: (event: PointerEvent<HTMLImageElement>) => {
      const at = pointOf(event);
      if (at === null || offline || event.button > 0) return;
      // So that a drag is followed past the picture's edge.
      (event.currentTarget as { setPointerCapture?: (id: number) => void }).setPointerCapture?.(event.pointerId);
      // A mark where you pressed, at once, before the picture answers.
      const around = surface.current?.getBoundingClientRect();
      if (around !== undefined) {
        setMark((old) => ({ x: event.clientX - around.left, y: event.clientY - around.top, turn: (old?.turn ?? 0) + 1 }));
      }
      const touch = event.pointerType === "touch";
      if (!touch) {
        event.preventDefault();
        keys.current?.focus({ preventScroll: true });
      }
      push(pointer.down(at, touch));
    },
    onPointerMove: (event: PointerEvent<HTMLImageElement>) => {
      const at = pointOf(event);
      if (at !== null) push(pointer.move(at));
    },
    onPointerUp: (event: PointerEvent<HTMLImageElement>) => {
      const at = pointOf(event);
      if (at === null) return;
      const { events, pressed } = pointer.up(at);
      push(events);
      // The phone's keyboard opens for a press on a text box, from the press itself.
      if (event.pointerType === "touch" && pressed) {
        if (inBox(at, input.boxes)) keys.current?.focus({ preventScroll: true });
        else keys.current?.blur();
      }
    },
    onPointerCancel: () => { pointer.cancel(); },
  };

  // The mark is a short CSS fade. Under reduced motion that animation is off, so a timer takes it away.
  useEffect(() => {
    if (mark === undefined) return undefined;
    const still = media("(prefers-reduced-motion: reduce)")?.matches === true;
    const id = window.setTimeout(() => { setMark(undefined); }, still ? 200 : 450);
    return () => { window.clearTimeout(id); };
  }, [mark]);

  const type = (box: HTMLTextAreaElement): void => {
    const text = box.value;
    box.value = "";
    for (let at = 0; at < text.length; at += 5_000) push([{ kind: "text", text: text.slice(at, at + 5_000) }]);
  };

  async function attach(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined || input.file === null) return;
    setMessage(undefined);
    if (file.size > MAX_FILE) {
      setMessage("That file is over 5 MB.");
      return;
    }
    const body = {
      control,
      box: input.file.id,
      name: file.name,
      type: file.type === "" ? "application/octet-stream" : file.type,
      data: await base64(file),
    };
    const outcome = await sendFile(jobId, body, { signal: new AbortController().signal });
    if (outcome.ok) latest.current.seen(outcome.value.input);
    else if (outcome.failure === "invalid") setMessage("This box doesn’t take that file.");
    else {
      setMessage("Couldn’t attach the file. Try again.");
      lost(outcome.failure);
    }
  }

  const menu = input.menu !== null && input.menu.id !== closed ? input.menu : null;
  const chosen = picked ?? menu?.options.flatMap((option, index) => (option.selected ? [index] : [])) ?? [];

  function choose(options: readonly number[]): void {
    if (menu === null) return;
    push([{ kind: "choose", menu: menu.id, options }]);
    setClosed(menu.id);
    setPicked(undefined);
  }

  return (
    <div className={full ? "takeover full" : "takeover"} ref={root}>
      <div className="hands-bar row wrap">
        {full ? (
          <button type="button" className="btn sec" data-focus-home="" aria-label="Leave. Shift+Escape returns to AxoFlow." onClick={() => { void navigate(-1); }}>Leave</button>
        ) : narrow ? (
          <button type="button" className="btn pri" onClick={() => { openView(navigate, location); }}>Open the form</button>
        ) : null}
        <button
          type="button"
          className="btn sec"
          data-focus-home={full ? undefined : ""}
          aria-label="Keyboard. Shift+Escape returns to AxoFlow."
          onClick={() => { keys.current?.focus({ preventScroll: true }); }}
        >
          Keyboard
        </button>
        {input.file === null ? null : (
          <button type="button" className="btn pri" onClick={() => { chooser.current?.click(); }}>Attach</button>
        )}
        {full ? <span className="small hands-say">You&rsquo;re in control. AxoFlow has stopped.</span> : null}
      </div>
      {full ? (
        <p className="small hands-status">
          {submitLocked ? "Submit stays locked. Shift+Escape returns to AxoFlow." : "Submit sends your application to the employer. Shift+Escape returns to AxoFlow."}{" "}
          <a className="textlink" href={postingUrl} target="_blank" rel="noopener noreferrer">Open the posting</a>
        </p>
      ) : null}
      {notices}
      {message === undefined ? null : <p role="alert" className="small">{message}</p>}
      <StarBorder>
        <div className="hands-surface" ref={surface}>
          <LivePicture jobId={jobId} host={host} shown={shown} saved={false} surface={touched} />
          <textarea
            ref={keys}
            className="hands-keys"
            aria-label="Type into the employer's page. Shift+Escape returns to AxoFlow."
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              const stroke = keyOf(event);
              if (stroke === undefined) return;
              event.preventDefault();
              if (stroke === "leave") root.current?.querySelector<HTMLElement>("[data-focus-home]")?.focus();
              else push([stroke]);
            }}
            onInput={(event) => {
              if (!("isComposing" in event.nativeEvent && event.nativeEvent.isComposing)) type(event.currentTarget);
            }}
            onCompositionEnd={(event) => { type(event.currentTarget); }}
            onPaste={(event) => {
              event.preventDefault();
              const text = event.clipboardData.getData("text").slice(0, 5_000);
              if (text !== "") push([{ kind: "paste", text }]);
            }}
          />
          {mark === undefined ? null : (
            <span
              key={mark.turn}
              className="tapmark"
              aria-hidden="true"
              style={{ left: mark.x, top: mark.y }}
              onAnimationEnd={() => { setMark(undefined); }}
            />
          )}
          {offline ? (
            <div className="hands-lost" role="status">
              <p><ShinyText text="Reconnecting" />. Your form is held for 30 minutes.</p>
            </div>
          ) : null}
        </div>
      </StarBorder>
      <input ref={chooser} type="file" className="sr" tabIndex={-1} aria-hidden="true" accept={input.file?.accept ?? ""}
        onChange={(event) => { void attach(event); }} />
      {menu === null ? null : (
        <div className="card cardp stack hands-menu" role="group" aria-label={menu.label || "Menu"}>
          <b>{menu.label || "Menu"}</b>
          <ul>
            {menu.options.map((option, index) => (
              <li key={index}>
                <button
                  type="button"
                  className={chosen.includes(index) ? "btn pri" : "btn ghost"}
                  aria-pressed={chosen.includes(index)}
                  onClick={() => {
                    if (!menu.multiple) choose([index]);
                    else setPicked(chosen.includes(index) ? chosen.filter((other) => other !== index) : [...chosen, index]);
                  }}
                >
                  {option.label}
                </button>
              </li>
            ))}
          </ul>
          <div className="row">
            {menu.multiple ? (
              <button type="button" className="btn pri" onClick={() => { choose(chosen); }}>Done</button>
            ) : null}
            <button type="button" className="btn sec" onClick={() => { setClosed(menu.id); setPicked(undefined); }}>Close</button>
          </div>
        </div>
      )}
      <p className="small hands-note">Click the page to type in it. Shift+Escape returns to AxoFlow.</p>
      {question}
    </div>
  );
}
