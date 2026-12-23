// The only place that calls fetch for the dashboard. Requests go to the origin's root, with no login, token or cookie
// added here: Tailscale Serve sets the login on the way in.
import { contract } from "./contract.ts";
import { parseAgainstSchema } from "./schema.ts";
import type { Application, JobsResponse } from "./types.ts";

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
  schemaName: "JobsResponse" | "Application",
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
