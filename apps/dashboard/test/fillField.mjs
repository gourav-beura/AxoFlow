// A fill field as the contract now requires. Tests pass only what they care about.
export const fillField = (more = {}) => ({
  key: more.key ?? more.label ?? "f1",
  kind: "text",
  control: "input",
  options: [],
  maxLength: null,
  multiple: false,
  label: "Field",
  required: true,
  status: "filled",
  note: null,
  source: null,
  answer: null,
  round: null,
  reason: null,
  ...more,
});
