import { useMemo } from "react";
import { getJobs, type Failure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { loadDashboard } from "../../api/load.ts";
import type { Job } from "../../api/types.ts";
import { waitingOnBoard } from "../../components/jobColumn.ts";
import { KeepFocus } from "../../components/KeepFocus.tsx";
import { loadStatusText, usePageStatus } from "../../components/LoadStatus.tsx";
import { useMood } from "../../components/MoodContext.tsx";
import { PreviewFrame } from "../../components/PreviewFrame.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { PREVIEW_JOBS } from "./previewJobs.ts";
import { ReviewView } from "./ReviewView.tsx";

export type ReviewSource = {
  readonly waitingCount: number;
};

function waitingCountOf(jobs: readonly Job[]): number {
  return jobs.filter(waitingOnBoard).length;
}

function SampleReview() {
  const waitingCount = useMemo(() => waitingCountOf(loadDashboard().jobs), []);
  return (
    <PreviewFrame>
      <ReviewView waitingCount={waitingCount} jobs={PREVIEW_JOBS} />
    </PreviewFrame>
  );
}

export function ReviewStateView({
  state,
  retry,
}: {
  readonly state: LoadState<ReviewSource, Failure>;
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
          <ReviewView waitingCount={state.value.waitingCount} jobs={PREVIEW_JOBS} />
        ) : null}
      </PreviewFrame>
    </KeepFocus>
  );
}

function LiveReview() {
  const { state, retry } = useLiveResource<ReviewSource, Failure>({
    cacheKey: "review",
    load: async (signal) => {
      const outcome = await getJobs({ signal });
      if (!outcome.ok) return outcome;
      return { ok: true, value: { waitingCount: waitingCountOf(outcome.value.jobs) } };
    },
    failed: "failed",
  });
  return <ReviewStateView state={state} retry={retry} />;
}

export function ReviewPage() {
  return SAMPLE_DATA ? <SampleReview /> : <LiveReview />;
}
