import { Link } from "react-router";
import { Chip } from "./Chip.tsx";

export function JobCard({
  to,
  company,
  title,
  platform,
  activity,
  paused,
  guided,
}: {
  to: string;
  company: string | null;
  title: string | null;
  platform: string;
  activity: string | null;
  paused: boolean;
  guided: boolean;
}) {
  return (
    <Link to={to} className="kc">
      <span className="t">
        <span className="co">{company ?? platform}</span>
        {company !== null ? <span className="pl">{platform}</span> : null}
      </span>
      {title !== null ? <span className="r">{title}</span> : null}
      {activity !== null ? <span className="m">{activity}</span> : null}
      {paused || guided ? (
        <span className="m">
          {paused ? <Chip label="Paused" tone="orange" /> : null}
          {guided ? <Chip label="Guided" tone="gray" /> : null}
        </span>
      ) : null}
    </Link>
  );
}
