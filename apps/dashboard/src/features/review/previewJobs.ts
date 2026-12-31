export type PreviewFlag = "New answer" | "Reviewer finding" | "Lower score";

export type PreviewJob = {
  readonly id: string;
  readonly company: string;
  readonly title: string;
  readonly platform: string;
  readonly score: number;
  readonly flags: readonly PreviewFlag[];
};

// Invented jobs for the Review preview. They are not jobs from GET /api/jobs, and Home, the board, Profile and the
// job page never import this file.
export const PREVIEW_JOBS: readonly PreviewJob[] = [
  {
    id: "preview-review-1",
    company: "Cedar Analytics",
    title: "Platform engineer",
    platform: "Greenhouse",
    score: 4.6,
    flags: [],
  },
  {
    id: "preview-review-2",
    company: "Harbor Notes",
    title: "Frontend engineer",
    platform: "Ashby",
    score: 4.4,
    flags: [],
  },
  {
    id: "preview-review-3",
    company: "Lumen Field",
    title: "Data engineer",
    platform: "Lever",
    score: 4.2,
    flags: [],
  },
  {
    id: "preview-review-4",
    company: "Nimbus Cart",
    title: "Backend engineer",
    platform: "Greenhouse",
    score: 4.1,
    flags: [],
  },
  {
    id: "preview-review-flag-1",
    company: "Pebble Health",
    title: "Staff engineer",
    platform: "Workday",
    score: 4.0,
    flags: ["New answer"],
  },
  {
    id: "preview-review-flag-2",
    company: "Quill Bank",
    title: "Security engineer",
    platform: "Ashby",
    score: 3.7,
    flags: ["Lower score"],
  },
];

export const PREVIEW_COMPANIES: readonly string[] = PREVIEW_JOBS.map((job) => job.company);
