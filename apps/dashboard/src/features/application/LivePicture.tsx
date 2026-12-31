// The browser frame of the prototype, with the live picture of the employer's page. The picture takes input only once you
// took the form over (TakeOver.tsx), through `surface`.
import { useEffect, useState, useSyncExternalStore, type ImgHTMLAttributes } from "react";
import { getFillFrame } from "../../api/client.ts";
import { Chip } from "../../components/Chip.tsx";
import { Icon } from "../../components/Icon.tsx";
import { watchFrames } from "./liveFrames.ts";

export const PICTURE_NAME = "The employer's page, live. The fields are listed below.";
export const HANDS_NAME = "The employer's page. Press it to use it.";
export const WHOLE_NAME = "The whole form as AxoFlow left it. The fields are listed below.";

function subscribeVisibility(run: () => void): () => void {
  document.addEventListener("visibilitychange", run);
  return () => { document.removeEventListener("visibilitychange", run); };
}

const isVisible = (): boolean => document.visibilityState === "visible";

export function LivePicture({
  jobId,
  host,
  shown,
  saved,
  version,
  surface,
  onTake,
}: {
  readonly jobId: string;
  readonly host: string | null;
  // Whether this tab is the one chosen. No picture is asked for otherwise, or while the page is hidden.
  readonly shown: boolean;
  // A finished fill shows its last picture.
  readonly saved: boolean;
  // A new reading after Fill these asks for the picture again, and keeps the last one until it arrives.
  readonly version?: number;
  // Set while you have the form: what the picture does with your presses.
  readonly surface?: ImgHTMLAttributes<HTMLImageElement> | undefined;
  // A click or tap takes shared control. Keyboard focus does not.
  readonly onTake?: ((point: { x: number; y: number }) => void) | undefined;
}) {
  const [picture, setPicture] = useState<string>();
  const [reconnecting, setReconnecting] = useState(false);
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, () => true);
  const watching = shown && visible;

  useEffect(() => {
    if (!watching) return undefined;
    return watchFrames({
      get: (after, signal) => getFillFrame(jobId, after, { signal }),
      onPicture: (blob) => { setPicture(URL.createObjectURL(blob)); },
      onReconnecting: setReconnecting,
      once: saved,
      setTimeout: (run, ms) => window.setTimeout(run, ms),
      clearTimeout: (id) => { window.clearTimeout(id); },
    });
  }, [jobId, watching, saved, version]);

  // Each picture's address is let go when the next one takes its place, and when the frame goes.
  useEffect(() => {
    if (picture === undefined) return undefined;
    return () => { URL.revokeObjectURL(picture); };
  }, [picture]);

  return (
    <div className="browser">
      <div className="btitle">
        <div className="lights" aria-hidden="true"><i /><i /><i /></div>
        <div className="url">
          <span>
            <Icon name="lock" size={12} stroke={2} />
            {host}
          </span>
        </div>
        {reconnecting ? (
          <Chip label="Reconnecting" tone="orange" icon="dot" />
        ) : (
          <Chip label={saved ? "Saved view" : "Live"} tone={saved ? "gray" : "blue"} {...(saved ? {} : { icon: "dot" as const })} />
        )}
      </div>
      {/* The last picture is the whole form, taller than the frame: the frame then scrolls, by keyboard too. */}
      {/* Without a picture the frame keeps its shape and its text is centred, as while the fill is open. */}
      <div
        className={saved && picture !== undefined ? "bview whole" : "bview"}
        {...(saved && picture !== undefined ? { tabIndex: 0, role: "region", "aria-label": "Picture of the filled form" } : {})}
      >
        {picture === undefined ? (
          <p className="small">No picture yet.</p>
        ) : (
          surface === undefined ? (
            <img
              src={picture}
              alt={saved ? WHOLE_NAME : PICTURE_NAME}
              width={1280}
              height={800}
              onClick={onTake === undefined ? undefined : (event) => {
                const box = event.currentTarget.getBoundingClientRect();
                onTake({
                  x: Math.round(((event.clientX - box.left) / box.width) * 1280),
                  y: Math.round(((event.clientY - box.top) / box.height) * 800),
                });
              }}
            />
          ) : (
            <img src={picture} alt={HANDS_NAME} {...surface} />
          )
        )}
      </div>
    </div>
  );
}
