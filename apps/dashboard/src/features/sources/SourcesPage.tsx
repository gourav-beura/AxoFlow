import { useMemo } from "react";
import { getJobs, type Failure } from "../../api/client.ts";
import { SAMPLE_DATA } from "../../api/config.ts";
import { loadDashboard } from "../../api/load.ts";
import type { Pull } from "../../api/types.ts";
import { KeepFocus } from "../../components/KeepFocus.tsx";
import { loadStatusText, usePageStatus } from "../../components/LoadStatus.tsx";
import { useMood } from "../../components/MoodContext.tsx";
import { PreviewFrame } from "../../components/PreviewFrame.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { useLiveResource } from "../../components/useLiveResource.ts";
import { SourcesView } from "./SourcesView.tsx";

export type SourcesLoad = {
  readonly pull: Pull;
};

function SampleSources() {
  const pull = useMemo(() => loadDashboard().pull, []);
  return (
    <PreviewFrame>
      <SourcesView pull={pull} />
    </PreviewFrame>
  );
}

export function SourcesStateView({
  state,
  retry,
}: {
  readonly state: LoadState<SourcesLoad, Failure>;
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
        {state.status === "ready" ? <SourcesView pull={state.value.pull} /> : null}
      </PreviewFrame>
    </KeepFocus>
  );
}

function LiveSources() {
  const { state, retry } = useLiveResource<SourcesLoad, Failure>({
    cacheKey: "sources",
    load: async (signal) => {
      const outcome = await getJobs({ signal });
      if (!outcome.ok) return outcome;
      return { ok: true, value: { pull: outcome.value.pull } };
    },
    failed: "failed",
  });
  return <SourcesStateView state={state} retry={retry} />;
}

export function SourcesPage() {
  return SAMPLE_DATA ? <SampleSources /> : <LiveSources />;
}
