// Generated from packages/api/openapi.json. Do not edit by hand.

export type FillOffer = "not_set_up" | "not_yours" | "not_supported" | "not_applied" | "answer_first" | "not_listed" | "no_profile" | "full" | "can_start";

export type FillState = "waiting" | "opening" | "filling" | "pausing" | "paused" | "needs_you" | "done" | "taken_over" | "ended";

export type FillReason = "captcha" | "check_blocked" | "unknown_page" | "stopped" | "job_changed" | "parked" | "time_limit" | "restarted" | "not_open" | "closed" | "browser_unavailable" | "browser_crashed" | null;

export type FillField = {
  label: string;
  required: boolean;
  status: "waiting" | "typing" | "filled" | "already_there" | "left_for_you" | "could_not_fill";
  note: "choice" | "file" | "question" | "not_in_profile" | "name_unclear" | "has_other_text" | "no_match" | "several_matches" | "no_result_in_time" | "school" | "school_several" | "not_needed" | null;
  source: "profile" | "saved_answer" | "write" | "resume" | "rule" | "you" | null;
  answer: string | null;
  round: number | null;
  reason: string | null;
  key: string;
  kind: "text" | "email" | "tel" | "url" | "long_text" | "choice" | "file" | "other";
  control: "input" | "textarea" | "select" | "radio" | "checkbox" | "combobox" | "file";
  options: readonly string[];
  maxLength: number | null;
  multiple: boolean;
};

export type FillSession = {
  canTakeOver: boolean;
  heldUntil: Time | null;
  takeOver: TakeOverState | null;
  id: string;
  state: FillState;
  reason: FillReason;
  startedAt: Time;
  fields: readonly FillField[];
  step: "reading" | "writing" | "waiting_for_letter" | "filling" | "checking" | null;
  round: number;
  verdict: "approved" | "needs_you" | "complete" | null;
  problem: "no_key" | "limit_reached" | "model_failed" | "too_many_fields" | "keeps_changing" | null;
  formVersion: number;
  formRead: boolean;
  canShare: boolean;
  share: ShareState | null;
  personEdited: boolean;
  delegated?: DelegatedHold | null;
};

export type Fill = {
  offer: FillOffer;
  host: string | null;
  session: FillSession | null;
};

export type FillRow = {
  question: boolean;
  connected: boolean;
  jobId: string;
  company: string | null;
  title: string | null;
  state: FillState;
  reason: FillReason;
  position: number | null;
  filled: number;
  total: number;
  startedAt: Time;
  step: "reading" | "writing" | "waiting_for_letter" | "filling" | "checking" | null;
  round: number;
  verdict: "approved" | "needs_you" | "complete" | null;
  problem: "no_key" | "limit_reached" | "model_failed" | "too_many_fields" | "keeps_changing" | null;
  failed: readonly {
    label: string;
    reason: string;
  }[];
};

export type FillList = {
  fills: readonly FillRow[];
};

export type FillControlRequest = {
  action: "pause" | "continue" | "carry_on" | "stop";
};

export type FillAnswer = {
  key: string;
  value: string;
} | {
  key: string;
  choose: readonly string[];
} | {
  key: string;
  picked: string;
};

export type FillAnswersRequest = {
  formVersion: number;
  answers: readonly FillAnswer[];
};

export type FillMatchesRequest = {
  formVersion: number;
  key: string;
  query: string;
};

export type FillMatches = {
  options: readonly string[];
  reason: "no_match" | "no_result_in_time" | null;
};

export type TakeOverState = {
  connected: boolean;
  sends: "none" | "sent" | "failed";
  blocked: string | null;
  idleSoon: boolean;
};

export type ShareState = {
  connected: boolean;
  idleSoon: boolean;
};

export type ShareRequest = {
  width: number;
  height: number;
  click?: {
    x: number;
    y: number;
  };
};

export type FormRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type FormMenu = {
  id: string;
  label: string;
  multiple: boolean;
  options: readonly {
    label: string;
    selected: boolean;
  }[];
};

export type FormFileWanted = {
  id: string;
  accept: string;
};

export type FormInput = {
  boxes: readonly FormRect[];
  menu: FormMenu | null;
  file: FormFileWanted | null;
};

export type TakeOverRequest = {
  width: number;
  height: number;
};

export type TakeOverResponse = {
  control: string;
  input: FormInput;
  fill: Fill;
};

export type FormInputResponse = {
  input: FormInput;
};

export type RenewRequest = {
  control: string;
};

export type InputEvent = {
  kind: "down";
  x: number;
  y: number;
} | {
  kind: "up";
  x: number;
  y: number;
} | {
  kind: "move";
  x: number;
  y: number;
} | {
  kind: "wheel";
  x: number;
  y: number;
  dx: number;
  dy: number;
} | {
  kind: "text";
  text: string;
} | {
  kind: "paste";
  text: string;
} | {
  kind: "key";
  key: string;
  shift: boolean;
  ctrl: boolean;
} | {
  kind: "choose";
  menu: string;
  options: readonly number[];
} | {
  kind: "resize";
  width: number;
  height: number;
};

export type InputRequest = {
  control: string;
  seq: number;
  seen: {
    width: number;
    height: number;
  };
  events: readonly InputEvent[];
};

export type FileRequest = {
  control: string;
  box: string;
  name: string;
  type: string;
  data: string;
};

export type SubmitOutcomeRequest = {
  answer: "submitted" | "not_submitted";
  control?: string;
};

export type Stage = "found" | "shortlisted" | "drafted" | "awaiting_approval" | "ready" | "submitting" | "waiting_code" | "filled" | "with_you" | "submitted" | "confirmed" | "needs_you" | "saved" | "skipped" | "failed";

export type Outcome = "pending" | "callback" | "interview" | "offer" | "rejected" | null;

export type Flag = "question" | "new_answer" | "review_finding" | "low_score";

export type Time = string;

export type Url = string;

export type Job = {
  takeOver?: "open" | "asked" | "submitted" | "not_submitted";
  id: string;
  company: string | null;
  title: string | null;
  platform: string;
  source: string;
  location: string | null;
  remote: boolean | null;
  score: number | null;
  scoreState: "none" | "waiting" | "scored" | "failed";
  match: JobMatch | null;
  stage: Stage;
  applyQueue: "not_offered" | "can_add" | "queued" | "queued_unlisted" | "started";
  writing: JobWriting | null;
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

export type JobWriting = {
  state: "queued_before" | "writing" | "fact_check" | "reviewing" | "waiting_approval" | "approved" | "needs_you";
  round: number;
  blocked: "no_key" | "no_profile" | "no_description" | "limit_reached" | "unavailable" | null;
  nextAt: Time | null;
  timeZone: string;
  problem: string | null;
};

export type Writing = {
  on: boolean;
};

export type JobMatch = {
  fits: readonly string[];
  gaps: readonly string[];
  concern: "none" | "role" | "seniority" | "location" | "work_authorization" | "pay";
  stale: boolean;
  at: Time;
};

export type Scoring = {
  state: "off" | "needs_profile" | "idle" | "working" | "limit_reached" | "unavailable";
  sent: number;
  waiting: number;
  stale: number;
  nextAt: Time | null;
};

export type JobsResponse = {
  jobs: readonly Job[];
  pull: Pull;
  scoring: Scoring;
  writing: Writing;
};

export type Pull = {
  on: boolean;
  titlesSaved: boolean;
  searched: boolean;
  running: PullRunning | null;
  lastFinished: PullFinished | null;
  againAt: string | null;
  nextAt: string;
  leftOutByLocation: number;
  leftOutByOther: number;
  notShown: number;
};

export type PullRunning = {
  boardsRead: number;
  boards: number;
};

export type PullFinished = {
  at: string;
  boardsRead: number;
  boards: number;
  newJobs: number | null;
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

export type Letter = {
  greeting: string;
  sentences: readonly {
    text: string;
    evidence: readonly {
      phrase: string;
      place: string | null;
    }[];
    startsParagraph: boolean;
  }[];
  name: string | null;
  comment: string | null;
  writtenAt: Time;
  approvedAt: Time | null;
  profileChanged: boolean;
  postingChanged: boolean;
};

export type Brief = {
  version: number;
  answers: readonly Answer[];
  factCheck: FactCheck | null;
  review: Review | null;
  resume: Resume | null;
  letter?: Letter;
};

export type ApprovalItem = {
  jobId: string;
  briefVersion: number;
};

export type ApprovalRequest = {
  approvals: readonly ApprovalItem[];
};

export type ApprovalError = {
  code: "brief_changed" | "flagged" | "not_found" | "wrong_stage";
  message: string;
};

export type ApprovedResult = {
  jobId: string;
  result: "approved";
  job?: Job;
};

export type RefusedResult = {
  jobId: string;
  result: "refused";
  error: ApprovalError;
};

export type ApprovalResult = ApprovedResult | RefusedResult;

export type ApprovalResponse = {
  results: readonly ApprovalResult[];
};

export type CommentRequest = {
  comment: string;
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

export type AnswerQuestion = "work_authorized" | "work_permit" | "sponsorship_now" | "sponsorship_future" | "pay_expectation" | "work_arrangement" | "employment_type" | "relocate" | "start_availability" | "target_titles" | "target_locations" | "excluded_title_words" | "excluded_locations" | "excluded_companies" | "gender" | "hispanic_or_latino" | "race" | "veteran_status" | "disability";

export type CountryCode = "AD" | "AE" | "AF" | "AG" | "AI" | "AL" | "AM" | "AO" | "AQ" | "AR" | "AS" | "AT" | "AU" | "AW" | "AX" | "AZ" | "BA" | "BB" | "BD" | "BE" | "BF" | "BG" | "BH" | "BI" | "BJ" | "BL" | "BM" | "BN" | "BO" | "BQ" | "BR" | "BS" | "BT" | "BV" | "BW" | "BY" | "BZ" | "CA" | "CC" | "CD" | "CF" | "CG" | "CH" | "CI" | "CK" | "CL" | "CM" | "CN" | "CO" | "CR" | "CU" | "CV" | "CW" | "CX" | "CY" | "CZ" | "DE" | "DJ" | "DK" | "DM" | "DO" | "DZ" | "EC" | "EE" | "EG" | "EH" | "ER" | "ES" | "ET" | "FI" | "FJ" | "FK" | "FM" | "FO" | "FR" | "GA" | "GB" | "GD" | "GE" | "GF" | "GG" | "GH" | "GI" | "GL" | "GM" | "GN" | "GP" | "GQ" | "GR" | "GS" | "GT" | "GU" | "GW" | "GY" | "HK" | "HM" | "HN" | "HR" | "HT" | "HU" | "ID" | "IE" | "IL" | "IM" | "IN" | "IO" | "IQ" | "IR" | "IS" | "IT" | "JE" | "JM" | "JO" | "JP" | "KE" | "KG" | "KH" | "KI" | "KM" | "KN" | "KP" | "KR" | "KW" | "KY" | "KZ" | "LA" | "LB" | "LC" | "LI" | "LK" | "LR" | "LS" | "LT" | "LU" | "LV" | "LY" | "MA" | "MC" | "MD" | "ME" | "MF" | "MG" | "MH" | "MK" | "ML" | "MM" | "MN" | "MO" | "MP" | "MQ" | "MR" | "MS" | "MT" | "MU" | "MV" | "MW" | "MX" | "MY" | "MZ" | "NA" | "NC" | "NE" | "NF" | "NG" | "NI" | "NL" | "NO" | "NP" | "NR" | "NU" | "NZ" | "OM" | "PA" | "PE" | "PF" | "PG" | "PH" | "PK" | "PL" | "PM" | "PN" | "PR" | "PS" | "PT" | "PW" | "PY" | "QA" | "RE" | "RO" | "RS" | "RU" | "RW" | "SA" | "SB" | "SC" | "SD" | "SE" | "SG" | "SH" | "SI" | "SJ" | "SK" | "SL" | "SM" | "SN" | "SO" | "SR" | "SS" | "ST" | "SV" | "SX" | "SY" | "SZ" | "TC" | "TD" | "TF" | "TG" | "TH" | "TJ" | "TK" | "TL" | "TM" | "TN" | "TO" | "TR" | "TT" | "TV" | "TW" | "TZ" | "UA" | "UG" | "UM" | "US" | "UY" | "UZ" | "VA" | "VC" | "VE" | "VG" | "VI" | "VN" | "VU" | "WF" | "WS" | "YE" | "YT" | "ZA" | "ZM" | "ZW";

export type AnswerReply = {
  state: "answered";
  values: readonly string[];
} | {
  state: "declined";
};

export type AnswerEntry = {
  question: AnswerQuestion;
  country: CountryCode | null;
  reply: AnswerReply;
  savedAt: Time;
};

export type AnswersResponse = {
  answers: readonly AnswerEntry[];
};

export type AnswerChange = {
  question: AnswerQuestion;
  country: CountryCode | null;
  from: AnswerReply | null;
  to: AnswerReply | null;
};

export type SaveAnswersRequest = {
  changes: readonly AnswerChange[];
};

export type Session = {
  email: string;
};

export type DelegatedSubmit = {
  mode: "off" | "dry_run" | "on";
  masterOn: boolean;
};

export type DelegatedSubmitRequest = {
  mode: "off" | "dry_run" | "on";
};

export type AskRequest = {
  control?: string;
};

export type AskSnapshotRequest = {
  snapshotId: string;
};

export type AskField = {
  key: string;
  label: string;
  required: boolean;
  value: string;
  prefilled: boolean;
  file: {
    bytes: number;
    sha256: string;
  } | null;
};

export type AskConfirm = {
  snapshotId: string;
  dryRun: boolean;
  submits: number;
  fields: readonly AskField[];
  message: string;
};

export type AskResult = {
  passed: boolean;
  clicked: boolean;
  dryRun: boolean;
  message: string;
};

export type DelegatedHold = {
  asking: boolean;
  finish: boolean;
  unsent: boolean;
};

export type DelegatedOutcomeRequest = {
  answer: "yes" | "not_yet" | "did_not";
};

export type DelegatedOutcomeResult = {
  ok: boolean;
};

export type FinishHandRequest = {
  width: number;
  height: number;
};

export type FinishHandResult = {
  control: string;
};

export type FinishControlRequest = {
  control: string;
};

export type LoginRequest = {
  email: string;
  password: string;
};

export type ResetPasswordRequest = {
  email: string;
  code: string;
  password: string;
};

export type PageName = "home" | "jobs" | "job" | "profile" | "other";

export type ErrorName = "Error" | "TypeError" | "RangeError" | "ReferenceError" | "SyntaxError" | "URIError" | "EvalError" | "AggregateError" | "DOMException" | "Other";

export type ReportFrame = {
  file: string;
  line: number;
  position: number;
};

export type PageReport = {
  kind: "page";
  page: PageName;
};

export type ErrorReport = {
  kind: "error";
  page: PageName;
  name: ErrorName;
  frames: readonly ReportFrame[];
};

export type ReportRequest = PageReport | ErrorReport;
