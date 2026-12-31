// The only place that calls fetch for the dashboard. Requests go to the origin's root, with no login, token or cookie
// added here: Tailscale Serve sets the login on the way in, and the browser sends its own session cookie, which this
// code cannot read.
import { SAMPLE_DATA } from "./config.ts";
import { contract } from "./contract.ts";
import { parseAgainstSchema } from "./schema.ts";
import type {
  AnswersResponse,
  Application,
  ApprovalResponse,
  Fill,
  FillAnswersRequest,
  FillMatches,
  FillMatchesRequest,
  FillControlRequest,
  FillList,
  FileRequest,
  FormInputResponse,
  InputRequest,
  SubmitOutcomeRequest,
  TakeOverRequest,
  TakeOverResponse,
  ShareRequest,
  Job,
  JobsResponse,
  LoginRequest,
  Profile,
  ProfileResponse,
  ReadResumeRequest,
  ReportRequest,
  ResetPasswordRequest,
  ResumeReading,
  SaveAnswersRequest,
  SaveProfileRequest,
  Session,
  DelegatedSubmit,
  DelegatedSubmitRequest,
  AskRequest,
  AskSnapshotRequest,
  AskConfirm,
  AskResult,
} from "./types.ts";

export type Failure = "forbidden" | "not-found" | "failed";

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: Failure };

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export type RequestOptions = {
  readonly signal: AbortSignal;
  readonly fetch?: Fetcher;
};

const FAILED: Outcome<never> = { ok: false, failure: "failed" };

// Which sign-in the page is in. A 401 for a request that was sent before the latest one is old news.
let sessionNumber = 0;
const signedOutListeners = new Set<() => void>();

// Calls `listener` when the server says that the session of this page has ended.
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => { signedOutListeners.delete(listener); };
}

// The account the page shows, as its header holds it: the email in base64url.
let account: string | undefined;

const base64url = (text: string): string =>
  btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

// The last list that passed the contract check and the tag the server gave it, for the named account. A reload sends
// the tag, and a 304 means the list is still this one (docs/adr/0059-faster-job-list.md). Kept in memory only.
type Tagged<T> = { readonly tag: string; readonly value: T };
let heldList: Tagged<JobsResponse> | undefined;

// A sign-in, with the account it is for, or a logout.
export function newSession(email?: string): void {
  sessionNumber += 1;
  heldList = undefined;
  account = email === undefined ? undefined : base64url(email);
}

// A request that needs a session. It names the account the page shows: the cookie is the browser's, so another tab can
// make it another account's, and the server then answers 401 instead of reading or writing that account.
async function send(path: string, init: RequestInit, options: RequestOptions): Promise<Response> {
  const sentIn = sessionNumber;
  const named = account === undefined
    ? init
    : { ...init, headers: { ...(init.headers as Record<string, string> | undefined), "AxoFlow-Account": account } };
  const response = await (options.fetch ?? fetch)(path, named);
  if (response.status === 401 && sentIn === sessionNumber) {
    for (const listener of signedOutListeners) listener();
  }
  return response;
}

// How a reload of a tagged answer asks and keeps: the answer this request says it holds, and where a new one goes.
type Reuse<T> = {
  readonly held: Tagged<T> | undefined;
  readonly keep: (answer: Tagged<T> | undefined) => void;
};

// Status decides the failure. The body of an error answer is never read. A 200 answer is shown only when it parses
// as JSON and matches the named schema in the contract. A 304 is an answer only to a request that sent a tag, and
// means the value that was sent with it.
async function getJson<T>(
  path: string,
  schemaName: "JobsResponse" | "Application" | "ProfileResponse" | "AnswersResponse" | "Fill" | "FillList" | "DelegatedSubmit",
  options: RequestOptions,
  reuse?: Reuse<T>,
): Promise<Outcome<T>> {
  const held = reuse?.held;
  let response: Response;
  try {
    response = await send(path, {
      method: "GET",
      headers: held === undefined
        ? { Accept: "application/json" }
        : { Accept: "application/json", "If-None-Match": held.tag },
      cache: "no-store",
      signal: options.signal,
    }, options);
  } catch {
    return FAILED;
  }
  if (response.status === 304 && held !== undefined) return { ok: true, value: held.value };
  if (response.status === 403) return { ok: false, failure: "forbidden" };
  if (response.status === 404) return { ok: false, failure: "not-found" };
  if (response.status !== 200) return FAILED;
  const value = await checked<T>(response, schemaName);
  if (value === undefined) return FAILED;
  const tag = response.headers.get("ETag");
  reuse?.keep(tag === null ? undefined : { tag, value });
  return { ok: true, value };
}

export function getJobs(
  options: RequestOptions,
): Promise<Outcome<JobsResponse>> {
  const sentIn = sessionNumber;
  // With no named account no tag is sent and nothing is kept.
  const reuse: Reuse<JobsResponse> | undefined = account === undefined ? undefined : {
    held: heldList,
    keep: (answer) => {
      if (sentIn === sessionNumber) heldList = answer;
    },
  };
  return getJson<JobsResponse>("/api/jobs", "JobsResponse", options, reuse);
}

export function getApplication(
  id: string,
  options: RequestOptions,
): Promise<Outcome<Application>> {
  return getJson<Application>(
    `/api/jobs/${encodeURIComponent(id)}`,
    "Application",
    options,
  );
}

export function getProfile(
  options: RequestOptions,
): Promise<Outcome<ProfileResponse>> {
  return getJson<ProfileResponse>("/api/profile", "ProfileResponse", options);
}

export function getDelegatedSubmit(
  options: RequestOptions,
): Promise<Outcome<DelegatedSubmit>> {
  return getJson<DelegatedSubmit>("/api/delegated-submit", "DelegatedSubmit", options);
}

export function saveDelegatedSubmit(
  body: DelegatedSubmitRequest,
  options: RequestOptions,
): Promise<SaveOutcome<DelegatedSubmit>> {
  return save<DelegatedSubmit>("/api/delegated-submit", body, "DelegatedSubmit", options);
}

export function startAsk(
  id: string,
  body: AskRequest,
  options: RequestOptions,
): Promise<SaveOutcome<AskConfirm>> {
  return save<AskConfirm>(`${fillPath(id)}/ask`, body, "AskConfirm", options);
}

export function confirmAsk(
  id: string,
  body: AskSnapshotRequest,
  options: RequestOptions,
): Promise<SaveOutcome<AskResult>> {
  return save<AskResult>(`${fillPath(id)}/ask/confirm`, body, "AskResult", options);
}

export function cancelAsk(
  id: string,
  body: AskSnapshotRequest,
  options: RequestOptions,
): Promise<SaveOutcome<Fill>> {
  return save<Fill>(`${fillPath(id)}/ask/cancel`, body, "Fill", options);
}

export function answerDelegated(
  id: string,
  body: { answer: "yes" | "not_yet" | "did_not" },
  options: RequestOptions,
): Promise<SaveOutcome<{ ok: boolean }>> {
  return save<{ ok: boolean }>(`${fillPath(id)}/delegated-outcome`, body, "DelegatedOutcomeResult", options);
}

export function startFinish(
  id: string,
  body: { width: number; height: number },
  options: RequestOptions,
): Promise<SaveOutcome<{ control: string }>> {
  return save<{ control: string }>(`${fillPath(id)}/finish`, body, "FinishHandResult", options);
}

export function getAnswers(
  options: RequestOptions,
): Promise<Outcome<AnswersResponse>> {
  return getJson<AnswersResponse>("/api/answers", "AnswersResponse", options);
}

// A file of up to 5 MB on a slow connection. The server itself gives up on its file store within 30 seconds.
const FILE_TIMEOUT_MS = 60_000;

// The account's own résumé, as the server holds it.
export async function getResume(options: RequestOptions): Promise<Outcome<Blob>> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(FILE_TIMEOUT_MS)]);
  try {
    const response = await send("/api/profile/resume", {
      method: "GET",
      headers: { Accept: "application/pdf" },
      cache: "no-store",
      signal,
    }, options);
    if (response.status === 403) return { ok: false, failure: "forbidden" };
    if (response.status === 404) return { ok: false, failure: "not-found" };
    if (response.status !== 200 || !response.headers.get("Content-Type")?.startsWith("application/pdf")) return FAILED;
    return { ok: true, value: await response.blob() };
  } catch {
    return FAILED;
  }
}

// The server gives the reading 120 seconds, so the browser waits a little longer for its answer.
const READ_TIMEOUT_MS = 150_000;
// A save that gets no answer ends, so that the form can be used again.
export const SAVE_TIMEOUT_MS = 30_000;

export type ReadFailure =
  | "forbidden"
  | "busy"
  | "too-large"
  | "unreadable"
  | "rejected"
  | "unavailable"
  | "failed";

export type ReadOutcome =
  | { readonly ok: true; readonly value: ResumeReading }
  | { readonly ok: false; readonly failure: ReadFailure };

const READ_FAILURES: { readonly [status: number]: ReadFailure } = {
  400: "rejected",
  403: "forbidden",
  409: "busy",
  413: "too-large",
  422: "unreadable",
  503: "unavailable",
};

export type SaveOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: "forbidden" | "changed" | "failed" }
  // The server's words for a refused value, `field: sentence`.
  | { readonly ok: false; readonly failure: "invalid"; readonly message: string };

// A write. The browser adds the Origin header the server checks.
function writeOf(body: unknown, options: RequestOptions): RequestInit {
  return {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: options.signal,
  };
}

async function postJson(
  path: string,
  body: unknown,
  options: RequestOptions,
): Promise<Response | undefined> {
  try {
    return await send(path, writeOf(body, options), options);
  } catch {
    return undefined;
  }
}

async function checked<T>(response: Response, schemaName: string): Promise<T | undefined> {
  try {
    const body: unknown = await response.json();
    return parseAgainstSchema(body, schemaName, contract) as T;
  } catch {
    return undefined;
  }
}

export async function readResume(
  body: ReadResumeRequest,
  options: RequestOptions,
): Promise<ReadOutcome> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);
  const response = await postJson("/api/profile/resume", body, { ...options, signal });
  if (response?.status !== 200) {
    return { ok: false, failure: READ_FAILURES[response?.status ?? 0] ?? "failed" };
  }
  const value = await checked<ResumeReading>(response, "ResumeReading");
  return value === undefined ? { ok: false, failure: "failed" } : { ok: true, value };
}

// A save ends after `SAVE_TIMEOUT_MS`. 409 means that what was loaded is out of date.
async function save<T>(
  path: string,
  body: unknown,
  schemaName: string,
  options: RequestOptions,
): Promise<SaveOutcome<T>> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]);
  const response = await postJson(path, body, { ...options, signal });
  if (response?.status === 403) return { ok: false, failure: "forbidden" };
  if (response?.status === 409) return { ok: false, failure: "changed" };
  if (response?.status === 400) {
    const error = await checked<{ message: string }>(response, "Error");
    if (error !== undefined) return { ok: false, failure: "invalid", message: error.message };
  }
  if (response?.status !== 200) return { ok: false, failure: "failed" };
  const value = await checked<T>(response, schemaName);
  return value === undefined ? { ok: false, failure: "failed" } : { ok: true, value };
}

export function saveProfile(
  body: SaveProfileRequest,
  options: RequestOptions,
): Promise<SaveOutcome<Profile>> {
  return save<Profile>("/api/profile", body, "Profile", options);
}

export function saveAnswers(
  body: SaveAnswersRequest,
  options: RequestOptions,
): Promise<SaveOutcome<AnswersResponse>> {
  return save<AnswersResponse>("/api/answers", body, "AnswersResponse", options);
}

export type SessionRead =
  | { readonly kind: "signed-in"; readonly session: Session }
  | { readonly kind: "signed-out" }
  | { readonly kind: "failed"; readonly forbidden: boolean };

// The session read gives up as a page's reload does.
const SESSION_TIMEOUT_MS = 10_000;

// Asks which account this browser is logged in to. A 401 here is an answer, not the end of a session.
export async function getSession(options: RequestOptions): Promise<SessionRead> {
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)("/api/session", {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(SESSION_TIMEOUT_MS)]),
    });
  } catch {
    return { kind: "failed", forbidden: false };
  }
  if (response.status === 401) return { kind: "signed-out" };
  if (response.status !== 200) return { kind: "failed", forbidden: response.status === 403 };
  const session = await checked<Session>(response, "Session");
  return session === undefined ? { kind: "failed", forbidden: false } : { kind: "signed-in", session };
}

const ACCOUNT_FAILURES = {
  wrong_login: "wrong-login",
  too_many_attempts: "locked",
  email_taken: "email-taken",
  first_account_needed: "first-account-needed",
  reset_code_invalid: "code-invalid",
  forbidden: "forbidden",
} as const;

export type AccountFailure = (typeof ACCOUNT_FAILURES)[keyof typeof ACCOUNT_FAILURES] | "failed";

export type AccountOutcome =
  | { readonly ok: true; readonly value: Session }
  | { readonly ok: false; readonly failure: AccountFailure }
  // The server's words for a refused email or password, `field: sentence`.
  | { readonly ok: false; readonly failure: "invalid"; readonly message: string };

// Log in, sign up and password reset. None of them needs a session, so a 401 here ends none.
async function enter(path: string, body: unknown, options: RequestOptions): Promise<AccountOutcome> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]);
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(path, writeOf(body, { ...options, signal }));
  } catch {
    return { ok: false, failure: "failed" };
  }
  if (response.status === 200) {
    const value = await checked<Session>(response, "Session");
    return value === undefined ? { ok: false, failure: "failed" } : { ok: true, value };
  }
  const error = await checked<{ code: string; message: string }>(response, "Error");
  if (error?.code === "invalid_request") return { ok: false, failure: "invalid", message: error.message };
  const known = ACCOUNT_FAILURES as { readonly [code: string]: AccountFailure | undefined };
  return { ok: false, failure: known[error?.code ?? ""] ?? "failed" };
}

export function logIn(body: LoginRequest, options: RequestOptions): Promise<AccountOutcome> {
  return enter("/api/session", body, options);
}

export function signUp(body: LoginRequest, options: RequestOptions): Promise<AccountOutcome> {
  return enter("/api/accounts", body, options);
}

export function resetPassword(body: ResetPasswordRequest, options: RequestOptions): Promise<AccountOutcome> {
  return enter("/api/password-reset", body, options);
}

// True when this browser is logged out: the server ended the session, or says there was none.
export async function logOut(options: RequestOptions): Promise<boolean> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]);
  try {
    const response = await (options.fetch ?? fetch)("/api/session/end", writeOf({}, { ...options, signal }));
    return response.status === 204 || response.status === 401;
  } catch {
    return false;
  }
}

// Queues the account's out-of-date and failed match scores. True when the server took it.
export async function refreshScores(options: RequestOptions): Promise<boolean> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]);
  const response = await postJson("/api/scores/refresh", {}, { ...options, signal });
  return response?.status === 204;
}

// Starts the search of the company boards, as the daily times do (ADR-0063). True when the server took the press: 204,
// which includes a search that already runs. 409 and no answer are false.
export async function startSearch(options: RequestOptions): Promise<boolean> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]);
  const response = await postJson("/api/pull/start", {}, { ...options, signal });
  return response?.status === 204;
}

// Adds a found job to the apply queue, or takes it back. Both answer with the job as it is after, end as a save does,
// and 409 means that the job has changed since the page showed it (docs/adr/0060-apply-queue.md).
export function queueJob(id: string, options: RequestOptions): Promise<SaveOutcome<Job>> {
  return save<Job>(`/api/jobs/${encodeURIComponent(id)}/queue`, {}, "Job", options);
}

export function takeBackJob(id: string, options: RequestOptions): Promise<SaveOutcome<Job>> {
  return save<Job>(`/api/jobs/${encodeURIComponent(id)}/take-back`, {}, "Job", options);
}

// Approves the letter the user read, by its version. The answer says approved or why not.
export function approveJob(
  jobId: string,
  briefVersion: number,
  options: RequestOptions,
): Promise<SaveOutcome<ApprovalResponse>> {
  return save<ApprovalResponse>("/api/approvals", { approvals: [{ jobId, briefVersion }] }, "ApprovalResponse", options);
}

// Asks for the letter again, with a comment or none.
export function sendBackJob(id: string, comment: string, options: RequestOptions): Promise<SaveOutcome<Job>> {
  return save<Job>(`/api/jobs/${encodeURIComponent(id)}/send-back`, { comment }, "Job", options);
}

// The forms being filled and, for one job, its fill (docs/adr/0062-live-filling.md).
export function getFills(options: RequestOptions): Promise<Outcome<FillList>> {
  return getJson<FillList>("/api/fills", "FillList", options);
}

const fillPath = (id: string): string => `/api/jobs/${encodeURIComponent(id)}/fill`;

export function getFill(id: string, options: RequestOptions): Promise<Outcome<Fill>> {
  return getJson<Fill>(fillPath(id), "Fill", options);
}

export type FrameOutcome =
  | { readonly kind: "frame"; readonly number: number; readonly picture: Blob }
  // Nothing newer came.
  | { readonly kind: "none" }
  // The job has no fill.
  | { readonly kind: "gone" }
  | { readonly kind: "failed" };

// The server holds a request for up to 10 seconds, so the browser waits a little longer.
const FRAME_TIMEOUT_MS = 15_000;

// The newest picture of the employer's page after the one numbered `after`.
export async function getFillFrame(id: string, after: number, options: RequestOptions): Promise<FrameOutcome> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(FRAME_TIMEOUT_MS)]);
  try {
    const response = await send(`${fillPath(id)}/frame?after=${String(after)}`, {
      method: "GET",
      headers: { Accept: "image/jpeg" },
      cache: "no-store",
      signal,
    }, options);
    if (response.status === 204) return { kind: "none" };
    if (response.status === 404) return { kind: "gone" };
    const number = Number(response.headers.get("AxoFlow-Frame"));
    if (response.status !== 200 || !Number.isInteger(number) || number < 1 ||
      !response.headers.get("Content-Type")?.startsWith("image/jpeg")) return { kind: "failed" };
    return { kind: "frame", number, picture: await response.blob() };
  } catch {
    return { kind: "failed" };
  }
}

// Fills the job's form. 409 means that the job can't be filled now.
export function fillJob(id: string, options: RequestOptions): Promise<SaveOutcome<Fill>> {
  return save<Fill>(fillPath(id), {}, "Fill", options);
}

// Pause, continue, carry on or stop. 409 means that the fill has moved on.
export function controlFill(
  id: string,
  action: FillControlRequest["action"],
  options: RequestOptions,
): Promise<SaveOutcome<Fill>> {
  return save<Fill>(`${fillPath(id)}/control`, { action }, "Fill", options);
}

// Puts the person's missing answers into the held form. 409 means that the fill has moved on.
export async function fillAnswers(
  id: string,
  body: FillAnswersRequest,
  options: RequestOptions,
): Promise<SaveOutcome<Fill>> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(60_000)]);
  const response = await postJson(`${fillPath(id)}/answers`, body, { ...options, signal });
  if (response?.status === 403) return { ok: false, failure: "forbidden" };
  if (response?.status === 409) return { ok: false, failure: "changed" };
  if (response?.status === 400) {
    const error = await checked<{ message: string }>(response, "Error");
    if (error !== undefined) return { ok: false, failure: "invalid", message: error.message };
  }
  if (response?.status !== 200) return { ok: false, failure: "failed" };
  const value = await checked<Fill>(response, "Fill");
  return value === undefined ? { ok: false, failure: "failed" } : { ok: true, value };
}

// Types a query into a held search box and returns the option texts. 409 means that the fill has moved on.
export async function fillMatches(
  id: string,
  body: FillMatchesRequest,
  options: RequestOptions,
): Promise<SaveOutcome<FillMatches>> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(60_000)]);
  const response = await postJson(`${fillPath(id)}/matches`, body, { ...options, signal });
  if (response?.status === 403) return { ok: false, failure: "forbidden" };
  if (response?.status === 409) return { ok: false, failure: "changed" };
  if (response?.status === 400) {
    const error = await checked<{ message: string }>(response, "Error");
    if (error !== undefined) return { ok: false, failure: "invalid", message: error.message };
  }
  if (response?.status !== 200) return { ok: false, failure: "failed" };
  const value = await checked<FillMatches>(response, "FillMatches");
  return value === undefined ? { ok: false, failure: "failed" } : { ok: true, value };
}

// A form you took over (docs/adr/0065-take-over.md). "moved" is that another device has control now, "lapsed" that the
// connection was away too long for this batch, and "changed" that the form has closed or moved on.
export type HandsFailure = "moved" | "lapsed" | "changed" | "invalid" | "failed";

export type HandsOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: HandsFailure };

const HANDS_CODES: { readonly [code: string]: HandsFailure | undefined } = {
  control_moved: "moved",
  take_over_lapsed: "lapsed",
  invalid_request: "invalid",
  file_too_large: "invalid",
};

// A renewal that takes longer than this is as good as none: the server's lift lasts 20 seconds.
const RENEW_TIMEOUT_MS = 8_000;

async function hands<T>(
  path: string,
  body: unknown,
  schemaName: string,
  options: RequestOptions,
  timeout = SAVE_TIMEOUT_MS,
): Promise<HandsOutcome<T>> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(timeout)]);
  const response = await postJson(path, body, { ...options, signal });
  if (response === undefined) return { ok: false, failure: "failed" };
  if (response.status !== 200) {
    const error = await checked<{ code: string }>(response, "Error");
    const failure = HANDS_CODES[error?.code ?? ""] ?? (response.status === 409 ? "changed" : "failed");
    return { ok: false, failure };
  }
  const value = await checked<T>(response, schemaName);
  return value === undefined ? { ok: false, failure: "failed" } : { ok: true, value };
}

export function takeOver(
  id: string,
  body: TakeOverRequest,
  options: RequestOptions,
): Promise<HandsOutcome<TakeOverResponse>> {
  return hands<TakeOverResponse>(`${fillPath(id)}/take-over`, body, "TakeOverResponse", options);
}

export function shareControl(
  id: string,
  body: ShareRequest,
  options: RequestOptions,
): Promise<HandsOutcome<TakeOverResponse>> {
  return hands<TakeOverResponse>(`${fillPath(id)}/share`, body, "TakeOverResponse", options);
}

export function handBack(
  id: string,
  control: string,
  options: RequestOptions,
): Promise<HandsOutcome<Fill>> {
  return hands<Fill>(`${fillPath(id)}/hand-back`, { control }, "Fill", options);
}

export function renewControl(
  id: string,
  control: string,
  options: RequestOptions,
): Promise<HandsOutcome<FormInputResponse>> {
  return hands<FormInputResponse>(`${fillPath(id)}/renew`, { control }, "FormInputResponse", options, RENEW_TIMEOUT_MS);
}

export function sendInput(
  id: string,
  body: InputRequest,
  options: RequestOptions,
): Promise<HandsOutcome<FormInputResponse>> {
  return hands<FormInputResponse>(`${fillPath(id)}/input`, body, "FormInputResponse", options);
}

export function sendFile(
  id: string,
  body: FileRequest,
  options: RequestOptions,
): Promise<HandsOutcome<FormInputResponse>> {
  return hands<FormInputResponse>(`${fillPath(id)}/file`, body, "FormInputResponse", options, FILE_TIMEOUT_MS);
}

// Your answer to "Did you submit it?".
export function answerSubmit(
  id: string,
  body: SubmitOutcomeRequest,
  options: RequestOptions,
): Promise<HandsOutcome<Job>> {
  return hands<Job>(`/api/jobs/${encodeURIComponent(id)}/submit-outcome`, body, "Job", options);
}

// A report that gets no answer ends.
const REPORT_TIMEOUT_MS = 5_000;

// Sends a page view or an error to the backend (docs/adr/0057-reporting-through-the-backend.md). Nothing waits for it
// and a failed answer is ignored, 401 included, so a report never changes what a person sees. Without a signed-in
// account, or in a sample build, nothing is sent and it returns false.
export function sendReport(body: ReportRequest, options: { readonly fetch?: Fetcher } = {}): boolean {
  if (SAMPLE_DATA || account === undefined) return false;
  const init = writeOf(body, { signal: AbortSignal.timeout(REPORT_TIMEOUT_MS) });
  const named = { ...init, headers: { ...(init.headers as Record<string, string>), "AxoFlow-Account": account } };
  try {
    void (options.fetch ?? fetch)("/api/reports", named).catch(() => undefined);
  } catch {
    // A report is never worth an error of its own.
  }
  return true;
}
