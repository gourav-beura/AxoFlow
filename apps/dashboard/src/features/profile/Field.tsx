import { fieldId, type FieldSpec } from "./formValues.ts";

// One labelled control. A blank one looks blank: there is no example text that could pass for a value.
export function Field({
  path,
  spec,
  value,
  message,
  onChange,
}: {
  readonly path: string;
  readonly spec: FieldSpec;
  readonly value: string;
  readonly message: string | undefined;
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
          onChange={(event) => { onChange(event.target.value); }}
          {...described}
        />
      )}
      {message === undefined ? null : <p className="bad" id={`${id}-error`}>{message}</p>}
    </div>
  );
}
