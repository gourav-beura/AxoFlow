import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { getFill, getFills, getJobs, queueJob, takeBackJob, type Failure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { loadDashboard } from "../../api/load.ts";
import type { Job, Pull, Scoring } from "../../api/types.ts";
import { isRunning } from "../../components/fills.ts";
import { homeFilters, homeJobHref } from "../../components/homeFilter.ts";
import { isBeingWritten } from "../../components/jobStatus.ts";
import { KeepFocus } from "../../components/KeepFocus.tsx";
import { REFRESH_INTERVAL_MS, WRITING_INTERVAL_MS } from "../../components/liveResource.ts";
import { FailureMessage, FORBIDDEN_MESSAGE, loadStatusText, usePageStatus } from "../../components/LoadStatus.tsx";
import { useMood, type Mood } from "../../components/MoodContext.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { useApplyQueue } from "../../components/applyQueue.ts";
import { ApplyNote } from "../../components/ApplyNote.tsx";
import { FillingNow } from "./FillingNow.tsx";
import { HomeView } from "./HomeView.tsx";
import { RunNow } from "./RunNow.tsx";
import { ScoringStatus } from "./ScoringStatus.tsx";

// The sample site searches for nothing, so it has no search state.
type HomeData = { readonly jobs: readonly Job[]; readonly pull?: Pull; readonly scoring?: Scoring };

// Reloads sooner while a letter is being written or checked.
const paceOf = (data: HomeData): number => (data.jobs.some(isBeingWritten) ? WRITING_INTERVAL_MS : REFRESH_INTERVAL_MS);

function moodFor(state: LoadState<HomeData, Failure>, jobs: readonly Job[]): Mood | undefined {
  if (state.status === "loading") return "recall";
  if (jobs.some(isBeingWritten)) return "work";
  return jobs.some((job) => job.writing?.state === "waiting_approval") ? "talk" : undefined;
}

export function HomePage() {
  return SAMPLE_DATA ? <SampleHome /> : <LiveHome />;
}

function SampleHome() {
  const jobs = useMemo(() => loadDashboard().jobs, []);
  return <HomeView jobs={jobs} />;
}

// The same request and cached list as the board, so going between the two pages shows the loaded jobs at once.
function LiveHome() {
  const updates = useRef(0);
  const { state, retry } = useLiveResource<HomeData, Failure>({
    cacheKey: "board",
    // A reload sent before "Update N scores" succeeded answers with the old count, so the list is asked once more.
    load: async (signal) => {
      let before;
      let answer;
      do {
        before = updates.current;
        answer = await getJobs({ signal });
      } while (before !== updates.current && !signal.aborted);
      return answer;
    },
    failed: "failed",
    pace: paceOf,
  });
  const reload = () => {
    updates.current += 1;
    retry();
  };
  return <HomeStateView state={state} retry={retry} onUpdated={reload} />;
}

type StateProps = {
  readonly state: LoadState<HomeData, Failure>;
  readonly retry: () => void;
  readonly onUpdated: () => void;
};

const NO_JOBS: readonly Job[] = [];
const SENDS = { queue: queueJob, "take-back": takeBackJob };

function HomeStateView({ state, retry, onUpdated }: StateProps) {
  const search = useLocation().search;
  const navigate = useNavigate();
  const searchRef = useRef(search);
  useLayoutEffect(() => { searchRef.current = search; }, [search]);
  const liveAbort = useRef<AbortController | undefined>(undefined);
  // Set while Home is on screen. A queue answer or fills read that lands after Home is left never navigates.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      liveAbort.current?.abort();
    };
  }, []);

  // Single Greenhouse Apply opens the Live tab only when that press started or queued a fill.
  const onSingleQueued = (job: Job): void => {
    if (!mounted.current || job.platform.toLowerCase() !== "greenhouse") return;
    liveAbort.current?.abort();
    const controller = new AbortController();
    liveAbort.current = controller;
    // The same 10 second limit as the app's fills watch.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    void getFills({ signal }).then((outcome) => {
      if (!mounted.current || controller.signal.aborted || !outcome.ok) return;
      if (outcome.value.fills.some((row) => row.jobId === job.id && isRunning(row.state))) {
        void navigate(`${homeJobHref(job.id, homeFilters(searchRef.current))}&tab=live`);
      }
    });
  };

  usePageStatus(loadStatusText(state));
  const { jobs, queue } = useApplyQueue(
    state.status === "ready" ? state.value.jobs : NO_JOBS,
    onUpdated,
    SENDS,
    "list",
    onSingleQueued,
  );
  useMood(moodFor(state, jobs));
  return (
    <KeepFocus ready={state.status === "ready"}>
      {state.status === "ready" ? (
        <HomeView
          jobs={jobs}
          queue={queue}
          pull={state.value.pull}
          runNow={state.value.pull === undefined ? null : <RunNow pull={state.value.pull} onStarted={onUpdated} />}
          filling={<FillingNow search={search} />}
          applyNote={<ApplyNote jobs={jobs} ask={getFill} />}
          scoringLine={state.value.scoring === undefined ? null : <ScoringStatus
              scoring={state.value.scoring}
              anyFailed={state.value.jobs.some((job) => job.scoreState === "failed")}
              onUpdated={onUpdated}
            />}
        />
      ) : (
        <div className="pad stack">
          {state.status === "failed" ? (
            <FailureMessage
              message={state.failure === "forbidden" ? FORBIDDEN_MESSAGE : "Couldn't load jobs."}
              onRetry={retry}
            />
          ) : null}
        </div>
      )}
    </KeepFocus>
  );
}
