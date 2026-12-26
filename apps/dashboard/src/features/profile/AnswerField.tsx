import { optionLabel, DECLINE_LABEL, type Question } from "./answerQuestions.ts";
import { BLANK, type Slot } from "./answersDraft.ts";

export const controlId = (key: string): string => `aq-${key}`;

// One question as a labelled group. Nothing is chosen or filled in until you do it.
export function AnswerField({
  question,
  id,
  label,
  slot,
  message,
  locked,
  onChange,
}: {
  readonly question: Question;
  // The first control's ID, so that a refused save and a new country can move the focus here.
  readonly id: string;
  readonly label: string;
  readonly slot: Slot;
  readonly message: string | undefined;
  // Changes are ignored while a save runs. The controls are not disabled, so that the focus stays.
  readonly locked: boolean;
  readonly onChange: (slot: Slot) => void;
}) {
  const { kind, options } = question;
  const described = message === undefined ? {} : { "aria-invalid": true, "aria-describedby": `${id}-error` };
  const legend = `${id}-label`;
  const typed = kind === "text" || kind === "list";

  const option = (value: string, index: number) => {
    const checked = !slot.declined && slot.choice.includes(value);
    return (
      <label key={value} className="opt">
        <input
          {...(index === 0 ? { id } : {})}
          {...described}
          type={kind === "one" ? "radio" : "checkbox"}
          name={id}
          checked={checked}
          onChange={() => {
            if (kind === "one") onChange({ ...slot, choice: [value], declined: false });
            else {
              const rest = slot.declined ? [] : slot.choice.filter((item) => item !== value);
              onChange({ ...slot, choice: checked ? rest : [...rest, value], declined: false });
            }
          }}
        />
        {optionLabel(value)}
      </label>
    );
  };

  const decline = (
    <label className="opt">
      <input
        type={kind === "one" ? "radio" : "checkbox"}
        name={id}
        checked={slot.declined}
        {...described}
        onChange={() => {
          if (typed) onChange({ ...slot, declined: !slot.declined });
          else onChange({ ...slot, choice: [], declined: kind === "one" || !slot.declined });
        }}
      />
      {DECLINE_LABEL}
    </label>
  );

  return (
    <fieldset className="aq">
      <legend id={legend}>{label}</legend>
      {kind === "text" ? (
        <input
          id={id}
          className="inp"
          type="text"
          autoComplete="off"
          aria-labelledby={legend}
          hidden={slot.declined}
          value={slot.text}
          readOnly={locked}
          onChange={(event) => { onChange({ ...slot, text: event.target.value }); }}
          {...described}
        />
      ) : null}
      {kind === "list" ? (
        <>
          <textarea
            id={id}
            className="inp"
            rows={3}
            aria-labelledby={legend}
            aria-describedby={message === undefined ? `${id}-hint` : `${id}-hint ${id}-error`}
            {...(message === undefined ? {} : { "aria-invalid": true })}
            hidden={slot.declined}
            value={slot.text}
            readOnly={locked}
            onChange={(event) => { onChange({ ...slot, text: event.target.value }); }}
          />
          <p className="small" id={`${id}-hint`} hidden={slot.declined}>One per line</p>
        </>
      ) : null}
      <div className="opts">
        {typed ? null : options.map(option)}
        {decline}
        {kind === "one" && (slot.declined || slot.choice.length > 0) ? (
          <button
            type="button"
            className="btn ghost"
            aria-label={`Clear: ${label}`}
            disabled={locked}
            onClick={() => {
              // The button goes, so the focus moves to the question's first option.
              document.getElementById(id)?.focus();
              onChange(BLANK);
            }}
          >
            Clear
          </button>
        ) : null}
      </div>
      {message === undefined ? null : <p className="bad" id={`${id}-error`}>{message}</p>}
    </fieldset>
  );
}
