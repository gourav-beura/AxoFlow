import { useEffect, useRef, useState } from "react";

// Where the bytes come from: the server for a saved résumé, or the file the person just chose. Undefined is a failure.
export type LoadResume = (signal: AbortSignal) => Promise<Blob | undefined>;

// The browser saves the bytes under the name they were uploaded with.
function saveFile(bytes: Blob, fileName: string): void {
  const url = URL.createObjectURL(bytes);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // Some browsers read the address after the click returns, so it is let go of later.
  window.setTimeout(() => { URL.revokeObjectURL(url); }, 60_000);
}

export function DownloadResume({
  fileName,
  load,
  text = "Download résumé",
}: {
  readonly fileName: string;
  readonly load: LoadResume;
  readonly text?: string;
}) {
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const running = useRef<AbortController>(undefined);
  useEffect(() => () => { running.current?.abort(); }, []);

  const download = async (): Promise<void> => {
    if (state === "loading") return;
    const controller = new AbortController();
    running.current = controller;
    setState("loading");
    const bytes = await load(controller.signal).catch(() => undefined);
    if (controller.signal.aborted) return;
    if (bytes === undefined) {
      setState("failed");
      return;
    }
    saveFile(bytes, fileName);
    setState("idle");
  };

  return (
    <>
      {/* Off while it loads, and not disabled, so that the focus stays. */}
      <button
        type="button"
        className="btn sec"
        aria-label="Download résumé"
        aria-disabled={state === "loading" || undefined}
        onClick={() => { void download(); }}
      >
        {text}
      </button>
      {state === "failed" ? <p role="alert" className="bad">Couldn&apos;t download your résumé. Try again.</p> : null}
    </>
  );
}
