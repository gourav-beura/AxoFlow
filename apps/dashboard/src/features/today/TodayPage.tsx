import { useMemo } from "react";
import { getFills, getJobs, type Failure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { loadDashboard } from "../../api/load.ts";
import type { FillRow, Job, Pull, Scoring } from "../../api/types.ts";
import { KeepFocus } from "../../components/KeepFocus.tsx";
import { loadStatusText, usePageStatus } from "../../components/LoadStatus.tsx";
import { useMood } from "../../components/MoodContext.tsx";
import { PreviewFrame } from "../../components/PreviewFrame.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { TodayView } from "./TodayView.tsx";

export type TodaySource = {
  readonly jobs: readonly Job[];
  readonly pull: Pull;
  readonly scoring: Scoring;
  readonly fills: readonly FillRow[];
};

const SAMPLE_PULL: Pull = {
  on: false,
  titlesSaved: false,
  searched: false,
  running: null,
  lastFinished: null,
  againAt: null,
  nextAt: "2026-12-30T12:00:00Z",
  leftOutByLocation: 0,
  leftOutByOther: 0,
  notShown: 0,
};

const SAMPLE_SCORING: Scoring = {
  state: "off",
  sent: 0,
  waiting: 0,
  stale: 0,
  nextAt: null,
};

function SampleToday() {
  const jobs = useMemo(() => loadDashboard().jobs, []);
  return (
    <PreviewFrame>
      <TodayView jobs={jobs} pull={SAMPLE_PULL} scoring={SAMPLE_SCORING} fills={[]} />
    </PreviewFrame>
  );
}

export function TodayStateView({
  state,
  retry,
}: {
  readonly state: LoadState<TodaySource, Failure>;
  readonly retry: () => void;
}) {
  usePageStatus(loadStatusText(state));
  useMood(state.status === "loading" ? "recall" : undefined);
  return (
    <KeepFocus ready={state.status === "ready"}>
      <PreviewFrame
        failed={state.status === "failed"}
        forbidden={state.status === "failed" && state.failure === "forbidden"}
        onRetry={retry}
      >
        {state.status === "ready" ? (
          <TodayView
            jobs={state.value.jobs}
            pull={state.value.pull}
            scoring={state.value.scoring}
            fills={state.value.fills}
          />
        ) : null}
      </PreviewFrame>
    </KeepFocus>
  );
}

function LiveToday() {
  const { state, retry } = useLiveResource<TodaySource, Failure>({
    cacheKey: "today",
    load: async (signal) => {
      const [jobsOutcome, fillsOutcome] = await Promise.all([getJobs({ signal }), getFills({ signal })]);
      if (!jobsOutcome.ok) return jobsOutcome;
      if (!fillsOutcome.ok) return fillsOutcome;
      return {
        ok: true,
        value: {
          jobs: jobsOutcome.value.jobs,
          pull: jobsOutcome.value.pull,
          scoring: jobsOutcome.value.scoring,
          fills: fillsOutcome.value.fills,
        },
      };
    },
    failed: "failed",
  });
  return <TodayStateView state={state} retry={retry} />;
}

export function TodayPage() {
  return SAMPLE_DATA ? <SampleToday /> : <LiveToday />;
}
