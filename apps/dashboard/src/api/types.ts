// Generated from packages/api/openapi.json. Do not edit by hand.

export type Stage = "found" | "shortlisted" | "drafted" | "awaiting_approval" | "ready" | "submitting" | "waiting_code" | "filled" | "with_you" | "submitted" | "confirmed" | "needs_you" | "saved" | "skipped" | "failed";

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

export type Address = {
  street: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string | null;
};

export type Education = {
  school: string | null;
  degree: string | null;
  field: string | null;
  start: string | null;
  end: string | null;
};

export type Experience = {
  company: string | null;
  title: string | null;
  location: string | null;
  start: string | null;
  end: string | null;
  highlights: readonly string[];
};

export type Project = {
  name: string | null;
  link: string | null;
  highlights: readonly string[];
};

export type Certification = {
  name: string | null;
  issuer: string | null;
  date: string | null;
};

export type ProfileDetails = {
  name: string | null;
  email: string | null;
  phone: string | null;
  address: Address;
  linkedin: string | null;
  github: string | null;
  website: string | null;
  summary: string | null;
  education: readonly Education[];
  experience: readonly Experience[];
  projects: readonly Project[];
  skills: readonly string[];
  certifications: readonly Certification[];
};

export type ResumeFile = {
  fileName: string;
  uploadedAt: Time;
};

export type Profile = {
  version: number;
  savedAt: Time;
  resume: ResumeFile | null;
  details: ProfileDetails;
};

export type ProfileResponse = {
  profile: Profile | null;
  resumeReading: "ready" | "not_set_up";
};

export type ResumeReading = {
  resumeId: string;
  fileName: string;
  details: ProfileDetails;
  notices: readonly ("shortened" | "id_number_removed")[];
};

export type ReadResumeRequest = {
  fileName: string;
  contentBase64: string;
};

export type SaveProfileRequest = {
  version: number | null;
  resumeId: string | null;
  details: ProfileDetails;
};
