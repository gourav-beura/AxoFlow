export type ChipTone = "blue" | "orange" | "green" | "red" | "gray";

export function Chip({ label, tone }: { label: string; tone: ChipTone }) {
  return <span className={`chip ${tone}`}>{label}</span>;
}
