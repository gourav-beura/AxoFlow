import type { CSSProperties } from "react";
import { Link } from "react-router";
import { Chip, StatusChip } from "./Chip.tsx";
import { CompanyMark } from "./CompanyMark.tsx";
import { isSubmitting, jobStatus } from "./jobStatus.ts";
import { StarBorder } from "./react-bits/StarBorder.tsx";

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
  moved = false,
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
  // The card has just changed column, so it flashes once.
  readonly moved?: boolean;
}) {
  const status = jobStatus({ stage, outcome, activity });
  const live = isSubmitting({ stage, paused });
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
      {company !== null || paused || guided ? (
        <span className="m">
          {company !== null ? <span className="pl">{platform}</span> : null}
          {paused ? <Chip label="Paused" tone="orange" /> : null}
          {guided ? <Chip label="Guided" tone="gray" /> : null}
        </span>
      ) : null}
      <span className="stline">
        <StatusChip status={status} />
      </span>
    </Link>
  );
  return live ? <StarBorder>{card}</StarBorder> : card;
}
