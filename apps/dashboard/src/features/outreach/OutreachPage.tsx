import { KeepFocus } from "../../components/KeepFocus.tsx";
import { loadStatusText, usePageStatus } from "../../components/LoadStatus.tsx";
import { useMood } from "../../components/MoodContext.tsx";
import { PreviewFrame } from "../../components/PreviewFrame.tsx";
import type { LoadState } from "../../components/refresh.ts";
import { OutreachView } from "./OutreachView.tsx";
import { PREVIEW_OUTREACH_SOURCE, type OutreachSource } from "./previewOutreach.ts";
import "./outreach.css";

export function OutreachStateView({
  state,
  retry,
}: {
  readonly state: LoadState<OutreachSource, "failed">;
  readonly retry: () => void;
}) {
  usePageStatus(loadStatusText(state));
  useMood(state.status === "loading" ? "recall" : undefined);
  return (
    <KeepFocus ready={state.status === "ready"}>
      <PreviewFrame
        failed={state.status === "failed"}
        forbidden={false}
        onRetry={retry}
      >
        {state.status === "ready" ? <OutreachView jobs={state.value.jobs} drafts={state.value.drafts} /> : null}
      </PreviewFrame>
    </KeepFocus>
  );
}

export function OutreachPage() {
  return (
    <OutreachStateView
      state={{ status: "ready", value: PREVIEW_OUTREACH_SOURCE, loadedAt: 0, refreshFailed: false }}
      retry={() => undefined}
    />
  );
}
