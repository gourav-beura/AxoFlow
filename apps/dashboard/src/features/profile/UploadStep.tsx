import { useState } from "react";
import { Axolotl } from "../../components/Axolotl.tsx";
import { useMood } from "../../components/MoodContext.tsx";
import { SpotlightCard } from "../../components/react-bits/SpotlightCard.tsx";
import { draft } from "./draft.ts";
import type { ChosenFile } from "./readFile.ts";

// The first card: a file to read, or the form by hand. Nothing is sent before a file is chosen.
export function UploadStep({
  canRead,
  replaces,
  problem,
  attempt,
}: {
  readonly canRead: boolean;
  readonly replaces: boolean;
  readonly problem: string | undefined;
  readonly attempt: number | undefined;
}) {
  const [over, setOver] = useState(false);
  useMood(over ? "listen" : undefined);
  const choose = (file: ChosenFile | undefined): void => {
    if (file !== undefined) draft.choose(file);
  };

  return (
    <div className="pad stack">
      <SpotlightCard
        className={over ? "card cardp stack upload over" : "card cardp stack upload"}
        aria-labelledby="upload-title"
        onDragOver={(event) => {
          if (!canRead) return;
          event.preventDefault();
          // Text or a link is refused, so the browser does not open a dragged link in place of the page.
          if (!event.dataTransfer.types.includes("Files")) {
            event.dataTransfer.dropEffect = "none";
            return;
          }
          setOver(true);
        }}
        onDragLeave={(event) => {
          // Moving onto a part of the card is not leaving it.
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setOver(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          if (canRead) choose(event.dataTransfer.files[0]);
        }}
      >
        <Axolotl state={over ? "listen" : "idle"} size={72} />
        <h2 id="upload-title" className="ttl">Start with your résumé</h2>
        {canRead ? (
          <>
            <p>
              Your résumé is sent to Anthropic&apos;s Claude API to be read, and stored on your server. Remove any ID or
              Social Security number first.
            </p>
            <div className="field">
              <label htmlFor="resume-file">Résumé file</label>
              <input
                id="resume-file"
                className="inp file"
                type="file"
                accept="application/pdf,.pdf"
                aria-describedby="resume-hint"
                onChange={(event) => {
                  choose(event.target.files?.[0]);
                  // So that choosing the same file again is a change.
                  event.target.value = "";
                }}
              />
              <p id="resume-hint" className="small">{over ? "Drop your résumé here" : "PDF, up to 5 MB"}</p>
            </div>
          </>
        ) : (
          <p>Reading résumés is not set up on the server.</p>
        )}
        {problem === undefined ? null : <p key={attempt} role="alert" className="bad again plain">{problem}</p>}
        {replaces ? <p>Your saved profile stays as it is until you save a new one.</p> : null}
        <div className="row wrap">
          <button type="button" className="btn sec" onClick={() => { draft.byHand(); }}>Fill in by hand</button>
          {replaces ? (
            <button type="button" className="btn ghost" onClick={() => { draft.cancel(); }}>Cancel</button>
          ) : null}
        </div>
      </SpotlightCard>
    </div>
  );
}
