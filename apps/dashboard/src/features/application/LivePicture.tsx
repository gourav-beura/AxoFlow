// The browser frame of the prototype, with the live picture of the employer's page. The picture takes no input, and
// nothing lies on top of it.
import { useEffect, useState, useSyncExternalStore } from "react";
import { getFillFrame } from "../../api/client.ts";
import { Chip } from "../../components/Chip.tsx";
import { Icon } from "../../components/Icon.tsx";
import { watchFrames } from "./liveFrames.ts";

export const PICTURE_NAME = "The employer's page, live. The fields are listed below.";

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
}: {
  readonly jobId: string;
  readonly host: string | null;
  // Whether this tab is the one chosen. No picture is asked for otherwise, or while the page is hidden.
  readonly shown: boolean;
  // A finished fill shows its last picture.
  readonly saved: boolean;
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
  }, [jobId, watching, saved]);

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
      <div className="bview">
        {picture === undefined ? (
          <p className="small">No picture yet.</p>
        ) : (
          <img src={picture} alt={PICTURE_NAME} width={1280} height={800} />
        )}
      </div>
    </div>
  );
}
