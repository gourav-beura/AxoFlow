// Request and response types from packages/api/openapi.json components.schemas.
// GET /api/jobs → JobsResponse. GET /api/jobs/{id} → Application.

export type Stage =
  | "found"
  | "shortlisted"
  | "drafted"
  | "awaiting_approval"
  | "ready"
  | "submitting"
  | "waiting_code"
  | "filled"
  | "with_you"
  | "submitted"
  | "confirmed"
  | "needs_you"
  | "saved"
  | "skipped"
  | "failed";

export type Outcome = "pending" | "callback" | "interview" | "offer" | "rejected" | null;

export type Flag = "question" | "new_answer" | "review_finding" | "low_score";

export type Time = string;

export type Url = string;

export type Job = {
  id: string;
  company: string | null;
  title: string | null;
  platform: string;
  source: string;
  location: string | null;
  remote: boolean | null;
  score: number | null;
  stage: Stage;
  paused: boolean;
  guided: boolean;
  activity: string | null;
  reason: string | null;
  flags: readonly Flag[];
  briefVersion: number | null;
  outcome: Outcome;
  foundAt: Time;
  updatedAt: Time;
  submittedAt: Time | null;
};

export type JobsResponse = {
  jobs: readonly Job[];
};

export type Salary = {
  min: number | null;
  max: number | null;
  currency: string;
};

export type Posting = {
  url: Url;
  description: string | null;
  postedAt: Time | null;
  salary: Salary | null;
};

export type Answer = {
  question: string;
  required: boolean;
  value: string | null;
  source: "profile" | "answer_bank" | "drafted" | null;
  isNew: boolean;
};

export type FactCheck = {
  passed: boolean;
  unsupportedClaims: readonly string[];
};

export type Review = {
  verdict: "PASS" | "CHANGES";
  findings: readonly string[];
};

export type Resume = {
  sections: readonly {
    name: string;
    original: readonly string[];
    tailored: readonly string[];
  }[];
};

export type Brief = {
  version: number;
  answers: readonly Answer[];
  factCheck: FactCheck | null;
  review: Review | null;
  resume: Resume | null;
};

export type Reply = {
  id: string;
  senderName: string | null;
  senderAddress: string;
  subject: string;
  receivedAt: Time;
  body: string;
};

export type HistoryEntry = {
  at: Time;
  by: string;
  text: string;
  verdict: string | null;
};

export type Proof = {
  checkedAt: Time;
  fields: readonly {
    label: string;
    approved: string | null;
    readBack: string | null;
    matches: boolean;
  }[];
};

export type Application = {
  job: Job;
  posting: Posting;
  brief: Brief | null;
  replies: readonly Reply[];
  history: readonly HistoryEntry[];
  proof: Proof | null;
};

export type OpenApiDocument = {
  components: {
    schemas: { readonly [name: string]: unknown };
  };
};
