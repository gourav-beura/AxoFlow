// The only place that calls fetch for the dashboard. Requests go to the origin's root, with no login, token or cookie
// added here: Tailscale Serve sets the login on the way in.
import { contract } from "./contract.ts";
import { parseAgainstSchema } from "./schema.ts";
import type {
  Application,
  JobsResponse,
  Profile,
  ProfileResponse,
  ReadResumeRequest,
  ResumeReading,
  SaveProfileRequest,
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

// Status decides the failure. The body of an error answer is never read. A 200 answer is shown only when it parses
// as JSON and matches the named schema in the contract.
async function getJson<T>(
  path: string,
  schemaName: "JobsResponse" | "Application" | "ProfileResponse",
  options: RequestOptions,
): Promise<Outcome<T>> {
  const send = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await send(path, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: options.signal,
    });
  } catch {
    return FAILED;
  }
  if (response.status === 403) return { ok: false, failure: "forbidden" };
  if (response.status === 404) return { ok: false, failure: "not-found" };
  if (response.status !== 200) return FAILED;
  try {
    const body: unknown = await response.json();
    return {
      ok: true,
      value: parseAgainstSchema(body, schemaName, contract) as T,
    };
  } catch {
    return FAILED;
  }
}

export function getJobs(
  options: RequestOptions,
): Promise<Outcome<JobsResponse>> {
  return getJson<JobsResponse>("/api/jobs", "JobsResponse", options);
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

export type SaveOutcome =
  | { readonly ok: true; readonly value: Profile }
  | { readonly ok: false; readonly failure: "forbidden" | "changed" | "failed" }
  // The server's words for a refused value, `field: sentence`.
  | { readonly ok: false; readonly failure: "invalid"; readonly message: string };

// A write. The browser adds the Origin header the server checks.
async function postJson(
  path: string,
  body: unknown,
  options: RequestOptions,
): Promise<Response | undefined> {
  const send = options.fetch ?? fetch;
  try {
    return await send(path, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: options.signal,
    });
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

export async function saveProfile(
  body: SaveProfileRequest,
  options: RequestOptions,
): Promise<SaveOutcome> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(SAVE_TIMEOUT_MS)]);
  const response = await postJson("/api/profile", body, { ...options, signal });
  if (response?.status === 403) return { ok: false, failure: "forbidden" };
  if (response?.status === 409) return { ok: false, failure: "changed" };
  if (response?.status === 400) {
    const error = await checked<{ message: string }>(response, "Error");
    if (error !== undefined) return { ok: false, failure: "invalid", message: error.message };
  }
  if (response?.status !== 200) return { ok: false, failure: "failed" };
  const value = await checked<Profile>(response, "Profile");
  return value === undefined ? { ok: false, failure: "failed" } : { ok: true, value };
}
