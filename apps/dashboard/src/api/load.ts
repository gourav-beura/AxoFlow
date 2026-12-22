// Loads GET /api/jobs and GET /api/jobs/{id} samples. No live backend.
import openapi from "../../../../packages/api/openapi.json" with { type: "json" };
import applicationAwaitingApproval from "../../../../packages/api/samples/application-awaiting-approval.json" with { type: "json" };
import applicationFound from "../../../../packages/api/samples/application-found.json" with { type: "json" };
import applicationNeedsYou from "../../../../packages/api/samples/application-needs-you.json" with { type: "json" };
import applicationSubmitted from "../../../../packages/api/samples/application-submitted.json" with { type: "json" };
import applicationWithYou from "../../../../packages/api/samples/application-with-you.json" with { type: "json" };
import jobsSample from "../../../../packages/api/samples/jobs.json" with { type: "json" };
import { parseAgainstSchema, type OpenApiDocument } from "./schema.ts";
import type { Application, Job, JobsResponse } from "./types.ts";

export type { Application, Job } from "./types.ts";
export { parseAgainstSchema } from "./schema.ts";

const MISSING_APPLICATION = "The full application sample is not in the contract yet.";

const APPLICATION_SAMPLES = [
  applicationFound,
  applicationAwaitingApproval,
  applicationWithYou,
  applicationSubmitted,
  applicationNeedsYou,
] as const;

export type DashboardData = {
  jobs: readonly Job[];
  applications: { readonly [id: string]: Application };
};

export type ApplicationView =
  | { kind: "application"; application: Application }
  | { kind: "list-only"; job: Job; message: string }
  | { kind: "unknown" };

const document: OpenApiDocument = openapi;

export function loadFromSamples(
  jobsValue: unknown,
  applicationValues: readonly unknown[],
  contract: OpenApiDocument,
): DashboardData {
  const jobsResponse = parseAgainstSchema(jobsValue, "JobsResponse", contract) as JobsResponse;
  const applications: { [id: string]: Application } = {};
  for (const sample of applicationValues) {
    const application = parseAgainstSchema(sample, "Application", contract) as Application;
    applications[application.job.id] = application;
  }
  return { jobs: jobsResponse.jobs, applications };
}

export function load(
  jobsValue: unknown = jobsSample,
  applicationValues: readonly unknown[] = APPLICATION_SAMPLES,
  contract: OpenApiDocument = document,
): DashboardData {
  return loadFromSamples(jobsValue, applicationValues, contract);
}

const dashboard: DashboardData = load();

export function loadDashboard(): DashboardData {
  return dashboard;
}

export function applicationView(id: string, data: DashboardData = dashboard): ApplicationView {
  const job = data.jobs.find((item) => item.id === id);
  if (job === undefined) return { kind: "unknown" };
  const application = data.applications[id];
  if (application === undefined) {
    return { kind: "list-only", job, message: MISSING_APPLICATION };
  }
  return { kind: "application", application };
}
