import { Icon } from "./Icon.tsx";
import type { JobStatus, StatusIcon } from "./jobStatus.ts";

export type ChipTone = "blue" | "orange" | "green" | "red" | "gray";

export function Chip({
  label,
  tone,
  icon,
  capitalize = false,
}: {
  readonly label: string;
  readonly tone: ChipTone;
  readonly icon?: StatusIcon;
  readonly capitalize?: boolean;
}) {
  return (
    <span className={`chip ${tone}`}>
      {icon === "dot" ? <i className="dot" aria-hidden="true" /> : null}
      {icon !== undefined && icon !== "dot" ? <Icon name={icon} size={12} stroke={2.2} /> : null}
      {capitalize ? <span className="cap-first">{label}</span> : label}
    </span>
  );
}

export function StatusChip({ status }: { readonly status: JobStatus }) {
  return <Chip label={status.label} tone={status.tone} icon={status.icon} capitalize={status.fromActivity} />;
}
