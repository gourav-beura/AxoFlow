import { useState, type ReactNode } from "react";

export type Tab = {
  readonly id: string;
  readonly label: string;
  // A function is told whether its section is the one shown.
  readonly content: ReactNode | ((shown: boolean) => ReactNode);
};

// The job's sections, one shown at a time. The others stay in the page, hidden. A refresh keeps the choice, or goes back
// to the first section when the chosen one is gone. `first` is the section shown with no choice made. `open` is the one
// to choose as the page loads: undefined while that is not known yet, or on a page with none, and null
// once it is known that there is none. `ask` chooses a section again each time its `key` is new, for a link that is
// followed while the page is already open.
export function JobTabs({
  tabs,
  side,
  first,
  open,
  ask,
}: {
  readonly tabs: readonly Tab[];
  readonly side: ReactNode;
  readonly first?: string | undefined;
  readonly open?: string | null | undefined;
  readonly ask?: { readonly id: string; readonly key: string } | undefined;
}) {
  type Choice = { readonly id?: string | undefined; readonly settled: boolean; readonly asked?: string | undefined };
  const [choice, setChoice] = useState<Choice>({ settled: false });
  if (ask !== undefined && ask.key !== choice.asked) setChoice({ id: ask.id, settled: true, asked: ask.key });
  else if (!choice.settled && open !== undefined) setChoice({ ...choice, id: open ?? choice.id, settled: true });
  const found = tabs.some((tab) => tab.id === choice.id);
  if (choice.id !== undefined && !found) setChoice({ settled: choice.settled, asked: choice.asked });
  const shown = found ? choice.id : (tabs.find((tab) => tab.id === first) ?? tabs[0])?.id;
  return (
    <div className="pad stack">
      <div>
        <div className="seg" role="group" aria-label="Job sections">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={tab.id === shown}
              onClick={() => { setChoice({ id: tab.id, settled: true, asked: choice.asked }); }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>
      <div className="jgrid">
        <div className="jmain">
          {tabs.map((tab) => (
            <div key={tab.id} className="stack" data-tab={tab.id} hidden={tab.id !== shown}>
              {typeof tab.content === "function" ? tab.content(tab.id === shown) : tab.content}
            </div>
          ))}
        </div>
        <div className="jside">{side}</div>
      </div>
    </div>
  );
}
