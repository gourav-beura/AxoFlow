// The résumé, drawn page by page inside the page with PDF.js (docs/adr/0049-resume-files-in-minio.md). The file is
// untrusted: PDF.js 6 compiles no code from it, its scripts are never run (that is a separate sandbox, not loaded), and
// no annotation layer is made, so nothing in it can be pressed. PDF.js and its worker are loaded on the first press.
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { useEffect, useId, useRef, useState } from "react";
import { DownloadResume, type LoadResume } from "./DownloadResume.tsx";

export type OpenPdf = {
  readonly pages: number;
  // Draws one page, `width` CSS pixels wide, into the empty `holder`.
  draw(page: number, holder: HTMLElement, width: number): { readonly done: Promise<void>; cancel(): void };
};

// The files PDF.js asks for only when a document needs them, which the build puts beside the app (vite.config.ts).
const dataUrl = (folder: string): string => `${import.meta.env.BASE_URL}assets/pdfjs/${folder}/`;

async function openWithPdfJs(bytes: Uint8Array, signal: AbortSignal): Promise<OpenPdf> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({
    data: bytes,
    enableXfa: false,
    cMapUrl: dataUrl("cmaps"),
    standardFontDataUrl: dataUrl("standard_fonts"),
    wasmUrl: dataUrl("wasm"),
  });
  // Ends the worker and frees the document, loaded or not.
  signal.addEventListener("abort", () => { void task.destroy(); });
  const document_ = await task.promise;
  return {
    pages: document_.numPages,
    draw(number, holder, width) {
      let cancelled = false;
      // Asked again after the await, where the answer may have changed.
      const left = (): boolean => cancelled;
      let stop = (): void => undefined;
      const done = (async () => {
        const page = await document_.getPage(number);
        if (left()) return;
        const scale = width / page.getViewport({ scale: 1 }).width;
        const viewport = page.getViewport({ scale });
        // Sharp on a high-density screen, up to three device pixels for one.
        const density = Math.min(window.devicePixelRatio || 1, 3);
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width * density);
        canvas.height = Math.floor(viewport.height * density);
        // The words are read from the text layer above the picture.
        canvas.setAttribute("aria-hidden", "true");
        const layer = document.createElement("div");
        layer.className = "textLayer";
        holder.style.height = `${String(viewport.height)}px`;
        holder.style.setProperty("--total-scale-factor", String(scale * page.userUnit));
        holder.replaceChildren(canvas, layer);
        const picture = page.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
        const words = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport });
        stop = () => {
          picture.cancel();
          words.cancel();
        };
        await Promise.all([picture.promise, words.render()]);
      })();
      return {
        done,
        cancel: () => {
          cancelled = true;
          stop();
        },
      };
    },
  };
}

// Held in an object so that a test, which has no canvas, can give its own.
export const pdfEngine = { open: openWithPdfJs };

function Page({
  pdf,
  number,
  width,
  onFailure,
}: {
  readonly pdf: OpenPdf;
  readonly number: number;
  readonly width: number;
  readonly onFailure: () => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (holder.current === null) return undefined;
    let left = false;
    const drawing = pdf.draw(number, holder.current, width);
    drawing.done.catch(() => { if (!left) onFailure(); });
    return () => {
      left = true;
      drawing.cancel();
    };
  }, [pdf, number, width, onFailure]);
  return <div ref={holder} className="preview-page" role="group" aria-label={`Page ${String(number)} of ${String(pdf.pages)}`} />;
}

type Shown = { readonly pdf?: OpenPdf; readonly failed: boolean };

function PreviewDialog({
  fileName,
  load,
  onClose,
}: {
  readonly fileName: string;
  readonly load: LoadResume;
  readonly onClose: () => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Shown>({ failed: false });
  const [width, setWidth] = useState(0);
  const [fail] = useState(() => () => { setShown({ failed: true }); });

  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
    closeButton.current?.focus();
    const measure = (): void => { setWidth(Math.floor(pages.current?.clientWidth ?? 0)); };
    measure();
    window.addEventListener("resize", measure);
    return () => { window.removeEventListener("resize", measure); };
  }, []);

  // Leaving this component, by Close, Escape, another page or a log out, ends the request and the document.
  useEffect(() => {
    const controller = new AbortController();
    const open = async (): Promise<void> => {
      const file = await load(controller.signal);
      if (file === undefined) throw new Error("no file");
      const pdf = await pdfEngine.open(new Uint8Array(await file.arrayBuffer()), controller.signal);
      if (!controller.signal.aborted) setShown({ pdf, failed: false });
    };
    open().catch(() => { if (!controller.signal.aborted) fail(); });
    return () => { controller.abort(); };
  }, [load, fail]);

  const { pdf, failed } = shown;
  const count = pdf === undefined ? "" : `${String(pdf.pages)} ${pdf.pages === 1 ? "page" : "pages"}`;
  return (
    <dialog ref={dialog} className="card preview" aria-labelledby={title} onClose={onClose}>
      <div className="preview-bar row wrap">
        <h2 id={title} className="h">Your résumé</h2>
        <p className="small" role="status">{failed ? "" : pdf === undefined ? "Loading your résumé…" : count}</p>
        <DownloadResume fileName={fileName} load={load} text="Download" />
        <button ref={closeButton} type="button" className="btn sec" onClick={() => { dialog.current?.close(); }}>Close</button>
      </div>
      <div className="preview-body">
        {failed ? <p role="alert" className="bad">Couldn&apos;t show your résumé.</p> : null}
        <div ref={pages} className="preview-pages">
          {pdf === undefined || width === 0
            ? null
            : Array.from({ length: pdf.pages }, (_, index) => (
              // A new width draws the page again, on a new canvas.
              <Page key={`${String(index)}-${String(width)}`} pdf={pdf} number={index + 1} width={width} onFailure={fail} />
            ))}
        </div>
      </div>
    </dialog>
  );
}

export function ResumePreview({ fileName, load }: { readonly fileName: string; readonly load: LoadResume }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn sec"
        aria-haspopup="dialog"
        aria-disabled={open || undefined}
        onClick={() => { setOpen(true); }}
      >
        Preview résumé
      </button>
      {open ? (
        <PreviewDialog
          fileName={fileName}
          load={load}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}
