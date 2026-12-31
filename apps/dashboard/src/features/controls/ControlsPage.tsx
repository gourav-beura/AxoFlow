import { KeepFocus } from "../../components/KeepFocus.tsx";
import { useMood } from "../../components/MoodContext.tsx";
import { PreviewFrame } from "../../components/PreviewFrame.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { ControlsView } from "./ControlsView.tsx";
import { PREVIEW_CONTROLS, type ControlsSource } from "./previewControls.ts";
import "./controls.css";

export function ControlsStateView({
  state,
  retry,
}: {
  readonly state: LoadState<ControlsSource, "failed">;
  readonly retry: () => void;
}) {
  useMood(state.status === "loading" ? "recall" : undefined);
  return (
    <KeepFocus ready={state.status === "ready"}>
      <PreviewFrame
        failed={state.status === "failed"}
        onRetry={retry}
      >
        {state.status === "loading" ? <p className="controls-stub">Loading controls</p> : null}
        {state.status === "ready" ? <ControlsView source={state.value} /> : null}
      </PreviewFrame>
    </KeepFocus>
  );
}

export function ControlsPage() {
  return (
    <ControlsStateView
      state={{ status: "ready", value: PREVIEW_CONTROLS, loadedAt: 0, refreshFailed: false }}
      retry={() => undefined}
    />
  );
}
