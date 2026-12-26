import { useMemo, useRef } from "react";
import { getJobs, type Failure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { loadDashboard } from "../../api/load.ts";
import type { Job, Pull, Scoring } from "../../api/types.ts";
import { KeepFocus } from "../../components/KeepFocus.tsx";
import { FailureMessage, FORBIDDEN_MESSAGE, loadStatusText, usePageStatus } from "../../components/LoadStatus.tsx";
import { useMood } from "../../components/MoodContext.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { useApplyQueue } from "./applyQueue.ts";
import { HomeView } from "./HomeView.tsx";
import { ScoringStatus } from "./ScoringStatus.tsx";

// The sample site searches for nothing, so it has no search state.
type HomeData = { readonly jobs: readonly Job[]; readonly pull?: Pull; readonly scoring?: Scoring };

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

function HomeStateView({ state, retry, onUpdated }: StateProps) {
  usePageStatus(loadStatusText(state));
  useMood(state.status === "loading" ? "recall" : undefined);
  const { jobs, queue } = useApplyQueue(state.status === "ready" ? state.value.jobs : NO_JOBS, onUpdated);
  return (
    <KeepFocus ready={state.status === "ready"}>
      {state.status === "ready" ? (
        <HomeView
          jobs={jobs}
          queue={queue}
          pull={state.value.pull}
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
