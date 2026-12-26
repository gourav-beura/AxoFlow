import type { CSSProperties } from "react";
import { Link } from "react-router";
import { Chip, StatusChip } from "./Chip.tsx";
import { CompanyMark } from "./CompanyMark.tsx";
import { isQueued, isSubmitting, jobStatus } from "./jobStatus.ts";
import { StarBorder } from "./react-bits/StarBorder.tsx";

// "Dec 24", in the reader's local time.
export const shortDate = (value: string): string =>
  new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export const startsWithRemote = (location: string): boolean => /^\s*remote(?![\p{L}\p{N}])/iu.test(location);

export function JobCard({
  to,
  company,
  title,
  platform,
  stage,
  outcome,
  activity,
  paused,
  guided,
  applyQueue,
  moved = false,
  found,
}: {
  readonly to: string;
  readonly company: string | null;
  readonly title: string | null;
  readonly platform: string;
  readonly stage: string;
  readonly outcome: string | null;
  readonly activity: string | null;
  readonly paused: boolean;
  readonly guided: boolean;
  readonly applyQueue?: string | undefined;
  // The card has just changed column, so it flashes once.
  readonly moved?: boolean;
  // Where the job is, whether it is remote and when it was found, on a card in Found.
  readonly found?:
    | { readonly location: string | null; readonly remote: boolean; readonly foundAt: string }
    | undefined;
}) {
  const status = jobStatus({ stage, outcome, activity, applyQueue });
  const live = isSubmitting({ stage, paused });
  const location = found?.location ?? null;
  // A location that starts with the word says it already.
  const remote = found?.remote === true && !startsWithRemote(location ?? "");
  // With no company the platform is the card's name, and is not repeated below.
  const name = company ?? platform;
  const card = (
    <Link
      to={to}
      className={["kc", live ? "live" : "", moved ? "flash" : ""].filter(Boolean).join(" ")}
      style={{ "--st": `var(--dot-${status.tone})` } as CSSProperties}
    >
      <span className="kh">
        <CompanyMark name={name} />
        <span className="kn">
          <b>{name}</b>
          {title !== null ? <span className="r">{title}</span> : null}
        </span>
      </span>
      {company !== null || paused || guided || location !== null || remote ? (
        <span className="m">
          {company !== null ? <span className="pl">{platform}</span> : null}
          {location !== null ? <span className="loc" title={location}>{location}</span> : null}
          {remote ? <Chip label="Remote" tone="gray" /> : null}
          {paused ? <Chip label="Paused" tone="orange" /> : null}
          {guided ? <Chip label="Guided" tone="gray" /> : null}
        </span>
      ) : null}
      <span className="stline">
        <StatusChip status={status} />
        {isQueued({ applyQueue }) ? <span className="small">Not applied yet</span> : null}
        {found !== undefined ? <span className="found">Found {shortDate(found.foundAt)}</span> : null}
      </span>
    </Link>
  );
  return live ? <StarBorder>{card}</StarBorder> : card;
}
