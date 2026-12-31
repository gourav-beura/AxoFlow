import type { Failure } from "../../api/client.ts";
import { KeepFocus } from "../../components/KeepFocus.tsx";
import { loadStatusText, usePageStatus } from "../../components/LoadStatus.tsx";
import { useMood } from "../../components/MoodContext.tsx";
import { PreviewFrame } from "../../components/PreviewFrame.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { ActivityView } from "./ActivityView.tsx";
import { PREVIEW_ACTIVITY, type ActivitySource } from "./previewActivity.ts";
import "./activity.css";

export function ActivityStateView({
  state,
  retry,
}: {
  readonly state: LoadState<ActivitySource, Failure>;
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
        {state.status === "ready" ? <ActivityView source={state.value} /> : null}
      </PreviewFrame>
    </KeepFocus>
  );
}

export function ActivityPage() {
  return (
    <ActivityStateView
      state={{ status: "ready", value: PREVIEW_ACTIVITY, loadedAt: 0, refreshFailed: false }}
      retry={() => undefined}
    />
  );
}
