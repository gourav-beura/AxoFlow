import { useEffect, useRef } from "react";
import { draft } from "./draft.ts";
import { fieldId, newEntry, type Entry, type FieldError, type FieldSpec, type Section } from "./formValues.ts";

// One labelled control. A blank one looks blank: there is no example text that could pass for a value.
export function Field({
  path,
  spec,
  value,
  message,
  locked,
  onChange,
}: {
  readonly path: string;
  readonly spec: FieldSpec;
  readonly value: string;
  readonly message: string | undefined;
  // Read-only, and not disabled, so that the focus stays where it is.
  readonly locked: boolean;
  readonly onChange: (value: string) => void;
}) {
  const id = fieldId(path);
  const described = message === undefined ? {} : { "aria-invalid": true, "aria-describedby": `${id}-error` };
  return (
    <div className={spec.multiline ? "field wide" : "field"}>
      <label htmlFor={id}>{spec.label}</label>
      {spec.multiline ? (
        <textarea
          id={id}
          className="inp"
          rows={4}
          value={value}
          readOnly={locked}
          onChange={(event) => { onChange(event.target.value); }}
          {...described}
        />
      ) : (
        <input
          id={id}
          className="inp"
          // Text for links: a browser would block a link with no scheme, which the server completes.
          type={spec.type === "url" ? "text" : (spec.type ?? "text")}
          inputMode={spec.type}
          autoComplete={spec.autoComplete ?? "off"}
          value={value}
          readOnly={locked}
          onChange={(event) => { onChange(event.target.value); }}
          {...described}
        />
      )}
      {message === undefined ? null : <p className="bad" id={`${id}-error`}>{message}</p>}
    </div>
  );
}

type ListSection = Extract<Section, { kind: "list" }>;

// One list of the form, such as Experience. Adding an entry moves the focus to its first field, and removing one moves
// it to the entry that took its place, or to the Add button.
export function EntryList({
  section,
  entries,
  error,
  locked,
}: {
  readonly section: ListSection;
  readonly entries: readonly Entry[];
  readonly error: FieldError | undefined;
  readonly locked: boolean;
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
                  message={error?.entry === entry.key && error.field === spec.key ? error.message : undefined}
                  locked={locked}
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
              disabled={locked}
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
          disabled={locked}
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
