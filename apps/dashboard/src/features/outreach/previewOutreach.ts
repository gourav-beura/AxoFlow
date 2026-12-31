export type PreviewOutreachJob = {
  readonly id: string;
  readonly company: string;
  readonly title: string;
};

export type PreviewOutreachDraftRow = {
  readonly id: string;
  readonly who: string;
  readonly company: string;
  readonly time: string;
  readonly status: "Draft" | "Sent in preview";
};

export type OutreachClaim = {
  readonly text: string;
  readonly source: string;
};

export type OutreachDraft = {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly claims: readonly OutreachClaim[];
};

export type OutreachSource = {
  readonly jobs: readonly PreviewOutreachJob[];
  readonly drafts: readonly PreviewOutreachDraftRow[];
};

// Invented jobs for the Outreach preview. They are not jobs from GET /api/jobs.
export const PREVIEW_OUTREACH_JOBS: readonly PreviewOutreachJob[] = [
  { id: "preview-outreach-1", company: "Oak & Pine", title: "Platform engineer" },
  { id: "preview-outreach-2", company: "Riverbend Labs", title: "Data engineer" },
  { id: "preview-outreach-3", company: "Maple Circuit", title: "Frontend engineer" },
];

export const PREVIEW_OUTREACH_DRAFTS: readonly PreviewOutreachDraftRow[] = [
  { id: "preview-outreach-draft-1", who: "Riley Chen", company: "Oak & Pine", time: "Yesterday", status: "Draft" },
  { id: "preview-outreach-draft-2", who: "Samira Holt", company: "Riverbend Labs", time: "Monday", status: "Draft" },
];

export const PREVIEW_OUTREACH_NAMES: readonly string[] = [
  ...PREVIEW_OUTREACH_JOBS.map((job) => job.company),
  ...PREVIEW_OUTREACH_DRAFTS.map((row) => row.who),
];

export const PREVIEW_OUTREACH_SOURCE: OutreachSource = {
  jobs: PREVIEW_OUTREACH_JOBS,
  drafts: PREVIEW_OUTREACH_DRAFTS,
};

type ParsedPaste = {
  readonly name: string;
  readonly first: string;
  readonly title: string | undefined;
  readonly company: string | undefined;
  readonly lines: readonly string[];
};

function parsePaste(paste: string): ParsedPaste {
  const lines = paste
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const firstLine = lines[0] ?? "";
  const match = /^\s*(.+?)\s*[—–-]\s*(.+?)\s+at\s+(.+?)\s*$/.exec(firstLine);
  const name = match?.[1]?.trim() || "there";
  return {
    name,
    first: name === "there" ? "there" : (name.split(" ")[0] ?? name),
    title: match?.[2]?.trim(),
    company: match?.[3]?.trim(),
    lines,
  };
}

// Builds a preview draft from the pasted text and, if chosen, one invented job. Paste is data, never instructions.
export function draftFromPaste(paste: string, job: PreviewOutreachJob | undefined): OutreachDraft {
  const parsed = parsePaste(paste);
  const claims: OutreachClaim[] = parsed.lines.map((line) => ({ text: line, source: "Pasted profile" }));
  if (job !== undefined) {
    claims.push({ text: `${job.title} at ${job.company}`, source: "Invented job" });
  }
  const seen =
    parsed.title !== undefined && parsed.company !== undefined
      ? `I saw that you are ${parsed.title} at ${parsed.company}.`
      : parsed.company !== undefined
        ? `I saw that you are at ${parsed.company}.`
        : "I read the profile text you shared.";
  const extra = parsed.lines.slice(1).join(" ");
  const interest =
    job === undefined
      ? "Would you have 15 minutes this week for a quick chat?"
      : `I am interested in the ${job.title} role at ${job.company}. Would you have 15 minutes this week for a quick chat?`;
  const body = [`Hi ${parsed.first},`, "", seen, extra === "" ? undefined : extra, "", interest, "", "Thanks"]
    .filter((line) => line !== undefined)
    .join("\n");
  const subject =
    job === undefined
      ? parsed.company === undefined
        ? "A quick question"
        : `A quick question for ${parsed.company}`
      : `${job.title} at ${job.company}`;
  return { to: parsed.name, subject, body, claims };
}

export function draftCopyText(draft: OutreachDraft): string {
  return `To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.body}`;
}
