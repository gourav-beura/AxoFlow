// The request and the toolbar heading of the live job page. No React here, so the Node tests can call them.
import { getApplication, type Failure } from "../../api/client.ts";
import type { Application } from "../../api/types.ts";
import { jobHeading } from "../../components/jobHeading.ts";
import type { LoadState } from "../../components/refresh.ts";

// The request for one job, by the id in the page's address.
export function applicationLoad(id: string): (signal: AbortSignal) => ReturnType<typeof getApplication> {
  return (signal) => getApplication(id, { signal });
}

// The job's name for the toolbar, once the job is loaded. A page that is loading or failed reports none.
export function applicationHeading(state: LoadState<Application, Failure>): string | undefined {
  return state.status === "ready" ? jobHeading(state.value.job) : undefined;
}
