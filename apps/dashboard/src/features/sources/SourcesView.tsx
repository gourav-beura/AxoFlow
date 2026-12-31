import { useLayoutEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import type { Pull } from "../../api/types.ts";
import { Chip } from "../../components/Chip.tsx";
import { Icon } from "../../components/Icon.tsx";
import { nextTime } from "../../components/PullStatus.tsx";
import { PreviewMark } from "../../components/PreviewFrame.tsx";
import { Counter } from "../../components/react-bits/Counter.tsx";
import { SpotlightCard } from "../../components/react-bits/SpotlightCard.tsx";
import {
  coverageCell,
  dayLabel,
  missedRunCount,
  PREVIEW_RUN,
  PREVIEW_SOURCES,
  PREVIEW_TITLES,
  weekOffsets,
  weekRange,
  type PreviewSource,
} from "./previewSources.ts";
import "./sources.css";

const WORD = { ok: "all runs finished", miss: "runs missed", off: "off", none: "not run" } as const;
const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const DATE_TIME: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", ...TIME };

function pullLine(pull: Pull): string {
  if (!pull.on) return "Automatic job search is off on this server.";
  if (!pull.titlesSaved) {
    return "No job titles saved. Add the titles you want, and AxoFlow looks for matching jobs three times a day.";
  }
  if (pull.running !== null) {
    return `Search running: ${String(pull.running.boardsRead)} of ${String(pull.running.boards)} boards read.`;
  }
  if (pull.lastFinished !== null) {
    return `Last search finished ${new Date(pull.lastFinished.at).toLocaleString(undefined, DATE_TIME)}. ${String(pull.lastFinished.boardsRead)} of ${String(pull.lastFinished.boards)} company boards read. Next: ${nextTime(pull.nextAt)}.`;
  }
  return `Next search at ${nextTime(pull.nextAt)}.`;
}

function boardCount(value: number) {
  return value < 1000 ? <Counter value={value} /> : value.toLocaleString();
}

export function SourcesView({
  pull,
  sources = PREVIEW_SOURCES,
}: {
  readonly pull: Pull;
  readonly sources?: readonly PreviewSource[];
}) {
  const [onById, setOnById] = useState<Readonly<Record<string, boolean>>>(() =>
    Object.fromEntries(sources.map((source) => [source.id, source.on])),
  );
  const [week, setWeek] = useState(0);
  const [selectedOff, setSelectedOff] = useState(0);
  const [selectedId, setSelectedId] = useState(sources[0]?.id ?? "");
  const [pressNote, setPressNote] = useState("");
  const liveSources = useMemo(
    () => sources.map((source) => ({ ...source, on: onById[source.id] ?? source.on })),
    [onById, sources],
  );
  const offs = weekOffsets(week);
  const selected = liveSources.find((source) => source.id === selectedId) ?? liveSources[0];
  const cell = selected === undefined ? undefined : coverageCell(selected, selectedOff);
  const missed = missedRunCount(liveSources, week);

  useLayoutEffect(() => {
    const showToday = () => {
      const node = document.querySelector("[data-today-col]");
      const scroller = document.querySelector(".sources-cov-scroll");
      if (!(node instanceof HTMLElement) || !(scroller instanceof HTMLElement)) return;
      const nodeRect = node.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      scroller.scrollLeft += nodeRect.right - scrollerRect.right;
    };
    showToday();
    window.addEventListener("resize", showToday);
    return () => {
      window.removeEventListener("resize", showToday);
    };
  }, [week]);

  if (sources.length === 0) {
    return (
      <div className="stack sources-page">
        <PullBlock pull={pull} />
        <SpotlightCard className="card cardp sources-empty">
          <p>No preview sources.</p>
        </SpotlightCard>
      </div>
    );
  }

  return (
    <div className="stack sources-page">
      <PullBlock pull={pull} />
      <section className="card list sources-run">
        <div>
          <PreviewMark>Preview, sample data. These are sample settings. The real run did not change.</PreviewMark>
          <b>Run settings</b>
        </div>
        <div>
          <span>Pause all</span>
          <b className="sp">Off</b>
        </div>
        <div>
          <span>Daily start time</span>
          <b className="sp">{PREVIEW_RUN.start}</b>
        </div>
        <div>
          <span>Daily cap</span>
          <b className="sp">{PREVIEW_RUN.cap}</b>
        </div>
        <div>
          <span>Dry run</span>
          <b className="sp">Off</b>
        </div>
        <div>
          <span>Greenhouse mode</span>
          <b className="sp">{PREVIEW_RUN.greenhouse}</b>
        </div>
        <div>
          <Link to="/controls">Open Controls</Link>
        </div>
      </section>
      <section className="card cardp stack" id="sources-cov">
        <PreviewMark>Preview, sample data. Coverage is invented.</PreviewMark>
        <div className="row wrap sources-week">
          <b>Search coverage</b>
          {missed > 0 ? (
            <Chip label={`${String(missed)} missed ${missed === 1 ? "run" : "runs"}`} tone="orange" icon="alert" />
          ) : (
            <Chip label="No missed runs" tone="green" icon="check" />
          )}
          <span className="sp row">
            <button
              type="button"
              className="btn ghost"
              disabled={week >= 3}
              onClick={() => {
                const next = Math.min(3, week + 1);
                setWeek(next);
                setSelectedOff(next * 7);
                setPressNote("The real coverage did not change.");
              }}
            >
              Earlier
            </button>
            <span className="small">{weekRange(week)}</span>
            <button
              type="button"
              className="btn ghost"
              disabled={week <= 0}
              onClick={() => {
                const next = Math.max(0, week - 1);
                setWeek(next);
                setSelectedOff(next * 7);
                setPressNote("The real coverage did not change.");
              }}
            >
              Later
            </button>
          </span>
        </div>
        <p className="small sources-scroll-hint">Swipe sideways to see later days.</p>
        <div className="sources-cov-scroll">
          <table className="sources-cov">
            <thead>
              <tr>
                <th scope="col">Source</th>
                {offs.map((off) => (
                  <th key={off} scope="col" data-today-col={off === week * 7 ? "" : undefined}>
                    {dayLabel(off)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {liveSources.map((source) => (
                <tr key={source.id}>
                  <th scope="row">{source.plat}</th>
                  {offs.map((off) => {
                    const item = coverageCell(source, off);
                    const pressed = source.id === selected?.id && off === selectedOff;
                    return (
                      <td key={off}>
                        <button
                          type="button"
                          className={`sources-cv ${item.st}`}
                          aria-pressed={pressed}
                          aria-label={`${source.name}, ${dayLabel(off)}: ${item.label}, ${WORD[item.st]}`}
                          onClick={() => {
                            setSelectedId(source.id);
                            setSelectedOff(off);
                            setPressNote("The real coverage did not change.");
                          }}
                        >
                          {item.st === "miss" ? <Icon name="alert" size={11} stroke={2.4} /> : null}
                          {item.label}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {selected !== undefined && cell !== undefined ? (
          <div className="stack sources-detail" aria-live="polite">
            <b>
              {selected.name}, {dayLabel(selectedOff)}
            </b>
            {cell.note !== "" ? <div className="small">{cell.note}</div> : null}
            {cell.runs.map((run) => (
              <div className="row" key={run.at}>
                <span className="small sources-at">{run.at}</span>
                <span>{run.text}</span>
              </div>
            ))}
            {cell.note === "" ? (
              <div className="row wrap">
                <span className="small">Titles searched</span>
                {PREVIEW_TITLES.map((title) => (
                  <Chip key={title} label={title} tone="gray" />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
      {liveSources.map((source) => (
        <section className="card cardp stack sources-card" key={source.id}>
          <PreviewMark>Preview, sample data</PreviewMark>
          <div className="row wrap sources-card-h">
            <span className="sources-av" aria-hidden="true">
              <Icon name="db" size={18} stroke={2} />
            </span>
            <div className="sources-card-name">
              <b>{source.name}</b>
              <div className="small">
                {boardCount(source.boards)} {source.unit} · {source.plat}
              </div>
            </div>
            <span className="row wrap">
              <Chip label={source.on ? "Active" : "Paused"} tone={source.on ? "blue" : "gray"} icon="dot" />
              <Chip label={source.fill ? "We fill these" : "Guided"} tone={source.fill ? "green" : "orange"} />
              <span className="sources-sw">
                <button
                  type="button"
                  className="sw"
                  role="switch"
                  aria-checked={source.on}
                  aria-label={`${source.name} is ${source.on ? "on" : "off"}`}
                  onClick={() => {
                    setOnById((current) => ({ ...current, [source.id]: !(current[source.id] ?? source.on) }));
                    setPressNote("The real source did not change.");
                  }}
                />
              </span>
            </span>
          </div>
          <div className="sources-meta small">
            <span>
              <Icon name="clock" size={14} stroke={2} />
              {source.sched}
            </span>
            <span>
              <Icon name="check" size={14} stroke={2} />
              Keeps jobs the Scout scores {source.thr.toFixed(1)} or more
            </span>
            <span>
              Last run {source.last}
              {source.found > 0 ? `: ${String(source.found)} found, ${String(source.kept)} kept` : ""}
            </span>
            <span>{source.next === null ? "Not scheduled" : `Next ${source.next}`}</span>
          </div>
        </section>
      ))}
      {pressNote === "" ? null : <p className="small sources-press">{pressNote}</p>}
      <div className="note">
        <Icon name="alert" size={18} stroke={2} />
        <div>
          Your criteria run first on every source. Only jobs that pass them reach the Scout.{" "}
          <Link to="/profile">Open Profile and criteria</Link>
        </div>
      </div>
    </div>
  );
}

function PullBlock({ pull }: { readonly pull: Pull }) {
  return (
    <div className="sources-pull">
      <p className="small">{pullLine(pull)}</p>
      {!pull.on || !pull.titlesSaved ? (
        <p>
          <Link to="/profile">{pull.titlesSaved ? "Open Profile and criteria" : "Add job titles"}</Link>
        </p>
      ) : null}
    </div>
  );
}
