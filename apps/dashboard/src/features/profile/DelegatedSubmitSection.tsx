import { useEffect, useState } from "react";
import { getDelegatedSubmit, saveDelegatedSubmit } from "../../api/client.ts";
import type { DelegatedSubmit } from "../../api/types.ts";

const LABEL: { readonly [mode in DelegatedSubmit["mode"]]: string } = {
  off: "Off",
  dry_run: "Dry run",
  on: "On",
};

// A real account setting. It is not a preview control, and it does not turn the server master switch on.
export function DelegatedSubmitSection() {
  const [setting, setSetting] = useState<DelegatedSubmit>();
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    void getDelegatedSubmit({ signal: abort.signal }).then((outcome) => {
      if (abort.signal.aborted) return;
      if (outcome.ok) setSetting(outcome.value);
      else setFailed(true);
    });
    return () => { abort.abort(); };
  }, []);

  async function choose(mode: DelegatedSubmit["mode"]): Promise<void> {
    setSaving(true);
    const outcome = await saveDelegatedSubmit({ mode }, { signal: new AbortController().signal });
    setSaving(false);
    if (outcome.ok) setSetting(outcome.value);
    else setFailed(true);
  }

  return (
    <section className="stack" aria-labelledby="delegated-submit-title">
      <h2 className="answers-title" id="delegated-submit-title">Ask AxoFlow to submit</h2>
      <p className="small">This setting is real and applies to this account. It is not a preview control. The server master switch stays off until it is turned on separately. Dry run checks the form and never clicks Submit.</p>
      {failed ? <p role="alert" className="small">The setting could not be read.</p> : null}
      {setting === undefined && !failed ? <p className="small">Loading the setting</p> : null}
      {setting === undefined ? null : (
        <div className="row wrap">
          {(["off", "dry_run", "on"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={setting.mode === mode ? "btn pri" : "btn sec"}
              aria-pressed={setting.mode === mode}
              disabled={saving}
              onClick={() => { void choose(mode); }}
            >
              {LABEL[mode]}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
