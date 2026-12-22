/** Checks the Scout's verdict and turns it into an action. The bands are career-ops'. */
export const APPLY_MIN = 4.0;
export const MAYBE_MIN = 3.0;
export const DIMENSIONS = ["cvMatch", "direction", "pay", "culture", "redFlags"] as const;

type Dimension = (typeof DIMENSIONS)[number];
type Status = "supported" | "partial" | "unknown";

export interface ScoutVerdict {
  score: number;
  dimensions: Record<Dimension, { status: Status; note: string }>;
  hardStops: string[];
  reason: string;
}

export function parseScoutVerdict(reply: string): ScoutVerdict {
  const value = JSON.parse(reply);
  const fail = (what: string): never => {
    throw new Error(`invalid Scout verdict: ${what}`);
  };
  if (typeof value?.score !== "number" || value.score < 1 || value.score > 5) fail("score must be 1 to 5");
  for (const name of DIMENSIONS) {
    const status = value.dimensions?.[name]?.status;
    if (!["supported", "partial", "unknown"].includes(status)) fail(`${name} needs a status`);
  }
  if (!Array.isArray(value.hardStops) || value.hardStops.some((stop: unknown) => typeof stop !== "string")) {
    fail("hardStops must be a list of strings");
  }
  if (typeof value.reason !== "string" || !value.reason.trim()) fail("reason is required");
  return value;
}

/** How well the evidence supports the score. Worked out here rather than asked of the model. */
export function confidence(verdict: ScoutVerdict): "low" | "medium" | "high" {
  const { cvMatch, direction } = verdict.dimensions;
  const statuses = DIMENSIONS.map((name) => verdict.dimensions[name].status);
  if (cvMatch.status === "unknown" || direction.status === "unknown") return "low";
  if (statuses.filter((status) => status === "unknown").length >= 2) return "low";
  return statuses.every((status) => status === "supported") ? "high" : "medium";
}

export interface Decision { action: "shortlist" | "ask" | "skip"; reason: string }

/** `sentByUser` is for a link the user shared: it is never dropped silently. */
export function decide(verdict: ScoutVerdict, { sentByUser = false } = {}): Decision {
  const because = (action: Decision["action"], reason: string): Decision => ({ action, reason });
  if (verdict.hardStops.length) return because(sentByUser ? "ask" : "skip", verdict.hardStops.join("; "));
  if (sentByUser) return because("shortlist", verdict.reason);
  if (verdict.score < MAYBE_MIN) return because("skip", verdict.reason);
  if (verdict.score < APPLY_MIN) return because("ask", `borderline at ${verdict.score}: ${verdict.reason}`);
  if (confidence(verdict) === "low") return because("ask", `scores well on thin evidence: ${verdict.reason}`);
  return because("shortlist", verdict.reason);
}
