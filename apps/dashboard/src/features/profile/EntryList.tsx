import { useEffect, useRef } from "react";
import { draft } from "./draft.ts";
import { fieldId, newEntry, type Entry, type FieldError, type Section } from "./formValues.ts";
import { Field } from "./Field.tsx";

type ListSection = Extract<Section, { kind: "list" }>;

// One list of the form, such as Experience. Adding an entry moves the focus to its first field, and removing one moves
// it to the entry that took its place, or to the Add button.
export function EntryList({
  section,
  entries,
  error,
}: {
  readonly section: ListSection;
  readonly entries: readonly Entry[];
  readonly error: FieldError | undefined;
}) {
  const { list, fields, one, title } = section;
  const pending = useRef<string | undefined>(undefined);
  const first = fields[0]?.key ?? "";
  const addId = fieldId(`${list}.add`);

  useEffect(() => {
    if (pending.current === undefined) return;
    document.getElementById(pending.current)?.focus();
    pending.current = undefined;
  });

  const setEntries = (next: (now: readonly Entry[]) => readonly Entry[]): void => {
    draft.change((values) => ({ ...values, lists: { ...values.lists, [list]: next(values.lists[list]) } }));
  };

  return (
    <section className="stack" aria-labelledby={`${addId}-title`}>
      <h2 className="h" id={`${addId}-title`}>{title}</h2>
      {entries.map((entry, index) => (
        <div key={entry.key} className="card cardp stack" role="group" aria-label={`${title} ${String(index + 1)}`}>
          <div className="fields">
            {fields.map((spec) => {
              const path = `${list}[${String(index)}].${spec.key}`;
              return (
                <Field
                  key={spec.key}
                  path={path}
                  spec={spec}
                  value={entry.fields[spec.key] ?? ""}
                  message={error?.path === path ? error.message : undefined}
                  onChange={(value) => {
                    setEntries((now) =>
                      now.map((item) =>
                        item.key === entry.key ? { ...item, fields: { ...item.fields, [spec.key]: value } } : item,
                      ),
                    );
                  }}
                />
              );
            })}
          </div>
          <div className="row">
            <button
              type="button"
              className="btn sec"
              aria-label={`Remove ${one} ${String(index + 1)}`}
              onClick={() => {
                pending.current =
                  index < entries.length - 1 ? fieldId(`${list}[${String(index)}].${first}`) : addId;
                setEntries((now) => now.filter((item) => item.key !== entry.key));
              }}
            >
              Remove
            </button>
          </div>
        </div>
      ))}
      <div className="row">
        <button
          type="button"
          id={addId}
          className="btn sec"
          aria-describedby={error?.path === `${list}.add` ? `${addId}-error` : undefined}
          onClick={() => {
            pending.current = fieldId(`${list}[${String(entries.length)}].${first}`);
            setEntries((now) => [...now, newEntry()]);
          }}
        >
          Add {one}
        </button>
        {error?.path === `${list}.add` ? <p className="bad" id={`${addId}-error`}>{error.message}</p> : null}
      </div>
    </section>
  );
}
