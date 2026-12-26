import { useState, type ReactNode } from "react";

export type Tab = { readonly id: string; readonly label: string; readonly content: ReactNode };

// The job's sections, one shown at a time. The others stay in the page, hidden. A refresh keeps the choice, or goes back
// to the first section when the chosen one is gone.
export function JobTabs({
  tabs,
  side,
  notice,
}: {
  readonly tabs: readonly Tab[];
  readonly side: ReactNode;
  // What the person should know before any section, above the tabs.
  readonly notice?: ReactNode;
}) {
  const [chosen, setChosen] = useState<string>();
  const found = tabs.some((tab) => tab.id === chosen);
  if (chosen !== undefined && !found) setChosen(undefined);
  const shown = found ? chosen : tabs[0]?.id;
  return (
    <div className="pad stack">
      {notice}
      <div>
        <div className="seg" role="group" aria-label="Job sections">
          {tabs.map((tab) => (
            <button key={tab.id} type="button" aria-pressed={tab.id === shown} onClick={() => { setChosen(tab.id); }}>
              {tab.label}
            </button>
          ))}
        </div>
      </div>
      <div className="jgrid">
        <div className="jmain">
          {tabs.map((tab) => (
            <div key={tab.id} className="stack" data-tab={tab.id} hidden={tab.id !== shown}>
              {tab.content}
            </div>
          ))}
        </div>
        <div className="jside">{side}</div>
      </div>
    </div>
  );
}
