// The résumé, drawn page by page inside the page with PDF.js (docs/adr/0049-resume-files-in-minio.md). The file is
// untrusted: PDF.js 6 compiles no code from it, its scripts are never run (that is a separate sandbox, not loaded), and
// no annotation layer is made, so nothing in it can be pressed. PDF.js and its worker are loaded on the first press.
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { useEffect, useId, useRef, useState } from "react";
import { DownloadResume, type LoadResume } from "./DownloadResume.tsx";

export type OpenPdf = {
  readonly pages: number;
  // Draws one page, `width` CSS pixels wide, into `holder`. What the holder shows stays until the new picture is ready.
  draw(page: number, holder: HTMLElement, width: number): { readonly done: Promise<void>; cancel(): void };
};

// The files PDF.js asks for only when a document needs them, which the build puts beside the app (vite.config.ts).
const dataUrl = (folder: string): string => `${import.meta.env.BASE_URL}assets/pdfjs/${folder}/`;

// Held in an object so that a test can give a stand-in for the library. It is not part of the code a visit loads.
export const pdfLibrary = { load: () => import("pdfjs-dist/legacy/build/pdf.mjs") };

async function openWithPdfJs(bytes: Uint8Array, signal: AbortSignal): Promise<OpenPdf> {
  const pdfjs = await pdfLibrary.load();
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
        canvas.width = Math.round(viewport.width * density);
        canvas.height = Math.round(viewport.height * density);
        // The words are read from the text layer above the picture.
        canvas.setAttribute("aria-hidden", "true");
        const layer = document.createElement("div");
        layer.className = "textLayer";
        holder.style.height = `${String(viewport.height)}px`;
        holder.style.setProperty("--total-scale-factor", String(scale * page.userUnit));
        const picture = page.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
        const words = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport });
        stop = () => {
          picture.cancel();
          words.cancel();
        };
        await Promise.all([picture.promise, words.render()]);
        if (!left()) holder.replaceChildren(canvas, layer);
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

// Where the reader is: a page, and how far into it the top of the area is. Undefined at the start of the résumé.
type Place = { readonly page: HTMLElement; readonly into: number };

function placeIn(area: HTMLElement): Place | undefined {
  if (area.scrollTop <= 0) return undefined;
  const top = area.getBoundingClientRect().top;
  const page = Array.from(area.querySelectorAll<HTMLElement>(".preview-page"))
    .find((each) => each.getBoundingClientRect().bottom > top);
  if (page === undefined) return undefined;
  const box = page.getBoundingClientRect();
  return box.height === 0 ? undefined : { page, into: (top - box.top) / box.height };
}

// Gives the pages their heights at a new width at once, and keeps the reader at the same place. Their old pictures
// stretch to the new size until they are drawn again.
function scalePages(area: HTMLElement, factor: number, place: Place | undefined): void {
  area.querySelectorAll<HTMLElement>(".preview-page").forEach((page) => {
    const height = parseFloat(page.style.height);
    if (height > 0) page.style.height = `${String(height * factor)}px`;
  });
  if (place === undefined) return;
  const box = place.page.getBoundingClientRect();
  area.scrollTop += box.top + place.into * box.height - area.getBoundingClientRect().top;
}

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
  const area = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const measured = useRef(0);
  // Kept as the reader scrolls: by the time a resize is heard of, the browser may already have moved the area.
  const place = useRef<Place>(undefined);
  const [shown, setShown] = useState<Shown>({ failed: false });
  const [width, setWidth] = useState(0);
  const [fail] = useState(() => () => { setShown({ failed: true }); });

  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
    closeButton.current?.focus();
    const measure = (): void => {
      const next = Math.floor(pages.current?.clientWidth ?? 0);
      const before = measured.current;
      measured.current = next;
      if (area.current !== null && before > 0 && next > 0 && next !== before) scalePages(area.current, next / before, place.current);
      setWidth(next);
    };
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
        <div className="preview-title">
          <h2 id={title} className="h">Your résumé</h2>
          <p className="small" role="status">{failed ? "" : pdf === undefined ? "Loading your résumé…" : count}</p>
        </div>
        <DownloadResume fileName={fileName} load={load} text="Download" />
        <button ref={closeButton} type="button" className="btn sec" onClick={() => { dialog.current?.close(); }}>Close</button>
      </div>
      {/* Can take the focus, so that the keyboard can scroll it in every browser. */}
      <div
        ref={area}
        className="preview-body"
        tabIndex={0}
        role="region"
        aria-label="Résumé pages"
        onScroll={(event) => { place.current = placeIn(event.currentTarget); }}
      >
        {failed ? <p role="alert" className="bad">Couldn&apos;t show your résumé.</p> : null}
        <div ref={pages} className="preview-pages">
          {pdf === undefined || width === 0
            ? null
            : Array.from({ length: pdf.pages }, (_, index) => (
              <Page key={index} pdf={pdf} number={index + 1} width={width} onFailure={fail} />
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
