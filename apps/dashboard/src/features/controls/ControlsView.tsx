import { useState } from "react";
import { Link } from "react-router";
import { Counter } from "../../components/react-bits/Counter.tsx";
import {
  PREVIEW_CAP_MAX,
  PREVIEW_CAP_MIN,
  type ControlsSource,
  type PreviewPlatform,
} from "./previewControls.ts";
import "./controls.css";

const IDLE_NOTE = "Preview only. The real setting did not change.";

function clampCap(value: number): number {
  return Math.min(PREVIEW_CAP_MAX, Math.max(PREVIEW_CAP_MIN, value));
}

export function ControlsView({ source }: { readonly source: ControlsSource }) {
  const [paused, setPaused] = useState(source.paused);
  const [start, setStart] = useState(source.start);
  const [cap, setCap] = useState(source.cap);
  const [dryRun, setDryRun] = useState(source.dryRun);
  const [platforms, setPlatforms] = useState(source.platforms);
  const [note, setNote] = useState(IDLE_NOTE);

  if (source.platforms.length === 0) {
    return (
      <section className="card cardp">
        <p>No preview controls.</p>
      </section>
    );
  }

  const setMode = (id: string, mode: PreviewPlatform["mode"]) => {
    setPlatforms((current) => current.map((platform) => (platform.id === id ? { ...platform, mode } : platform)));
    setNote("Preview only. The real mode did not change.");
  };

  return (
    <div className="stack controls-page">
      <p className="controls-note">These controls change this page only. The real run settings did not change.</p>
      <h2 className="h">Run settings</h2>
      <section className="card list">
        <div>
          <span>Pause all</span>
          <button
            type="button"
            className="sw sp"
            role="switch"
            aria-checked={paused}
            aria-label="Pause all"
            onClick={() => {
              setPaused((value) => !value);
              setNote("Preview only. The real run was not paused or resumed.");
            }}
          />
        </div>
        <div className="controls-start">
          <label htmlFor="controls-start">Daily start time</label>
          <input
            className="inp sp controls-time"
            id="controls-start"
            type="time"
            value={start}
            aria-label="Daily start time"
            onChange={(event) => {
              setStart(event.target.value);
              setNote("Preview only. The real start time did not change. Real search times stay 6 AM, 12 PM, and 6 PM.");
            }}
          />
        </div>
        <div>
          <span>Daily cap</span>
          <span className="sp row controls-step">
            <button
              type="button"
              className="ibtn"
              aria-label="Lower the cap"
              onClick={() => {
                setCap((value) => clampCap(value - 1));
                setNote("Preview only. The real cap did not change.");
              }}
            >
              −
            </button>
            <b className="controls-cap">
              <Counter value={cap} />
            </b>
            <button
              type="button"
              className="ibtn"
              aria-label="Raise the cap"
              onClick={() => {
                setCap((value) => clampCap(value + 1));
                setNote("Preview only. The real cap did not change.");
              }}
            >
              +
            </button>
          </span>
        </div>
        <div>
          <span className="controls-grow">
            Dry run
            <div className="small">Forms are filled but never sent.</div>
          </span>
          <button
            type="button"
            className="sw"
            role="switch"
            aria-checked={dryRun}
            aria-label="Dry run"
            onClick={() => {
              setDryRun((value) => !value);
              setNote("Preview only. The real dry-run setting did not change.");
            }}
          />
        </div>
      </section>
      <h2 className="h">Mode and appearance</h2>
      <section className="card list">
        <div>
          <span>
            <b>Approval mode by platform</b>
            <div className="small">Flagged applications always wait for you.</div>
          </span>
        </div>
        {platforms.map((platform) => (
          <div className="controls-mode" key={platform.id}>
            <span className="controls-grow">
              {platform.name}
              <div className="small">{platform.detail}</div>
            </span>
            {platform.mode === "guided" ? (
              <span className="small">Guided</span>
            ) : (
              <span className="seg" role="group" aria-label={`${platform.name} mode`}>
                <button
                  type="button"
                  aria-pressed={platform.mode === "approve"}
                  onClick={() => {
                    setMode(platform.id, "approve");
                  }}
                >
                  Approve
                </button>
                <button
                  type="button"
                  aria-pressed={platform.mode === "auto"}
                  onClick={() => {
                    setMode(platform.id, "auto");
                  }}
                >
                  Automatic
                </button>
              </span>
            )}
          </div>
        ))}
      </section>
      <section className="card list">
        <div>
          <span>Appearance</span>
          <span className="sp small">Use the theme button in the toolbar.</span>
        </div>
        <div>
          <span>Profile and criteria</span>
          <Link to="/profile" className="btn sec sp">
            Open
          </Link>
        </div>
      </section>
      <p className="controls-status" role="status">
        {note}
      </p>
    </div>
  );
}
