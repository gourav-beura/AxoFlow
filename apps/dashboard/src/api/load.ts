// The invented samples for the Tailscale prod site and for the sample setting. Read only when SAMPLE_DATA is on.
import answersSample from "../../../../packages/api/samples/answers.json" with { type: "json" };
import applicationAwaitingApproval from "../../../../packages/api/samples/application-awaiting-approval.json" with { type: "json" };
import applicationFound from "../../../../packages/api/samples/application-found.json" with { type: "json" };
import applicationNeedsYou from "../../../../packages/api/samples/application-needs-you.json" with { type: "json" };
import applicationSubmitted from "../../../../packages/api/samples/application-submitted.json" with { type: "json" };
import applicationWithYou from "../../../../packages/api/samples/application-with-you.json" with { type: "json" };
import jobsSample from "../../../../packages/api/samples/jobs.json" with { type: "json" };
import profileSample from "../../../../packages/api/samples/profile.json" with { type: "json" };
import { contract } from "./contract.ts";
import { parseAgainstSchema, type OpenApiDocument } from "./schema.ts";
import type { AnswerEntry, AnswersResponse, Application, Job, JobsResponse, Profile, ProfileResponse } from "./types.ts";

export type { Application, Job } from "./types.ts";
export { parseAgainstSchema } from "./schema.ts";

const MISSING_APPLICATION =
  "The full application sample is not in the contract yet.";

const APPLICATION_SAMPLES = [
  applicationFound,
  applicationAwaitingApproval,
  applicationWithYou,
  applicationSubmitted,
  applicationNeedsYou,
] as const;

export type DashboardData = {
  jobs: readonly Job[];
  pull: JobsResponse["pull"];
  scoring: JobsResponse["scoring"];
  applications: { readonly [id: string]: Application };
};

export type ApplicationView =
  | { kind: "application"; application: Application }
  | { kind: "list-only"; job: Job; message: string }
  | { kind: "unknown" };

export function loadFromSamples(
  jobsValue: unknown,
  applicationValues: readonly unknown[],
  contract: OpenApiDocument,
): DashboardData {
  const jobsResponse = parseAgainstSchema(
    jobsValue,
    "JobsResponse",
    contract,
  ) as JobsResponse;
  const applications: { [id: string]: Application } = {};
  for (const sample of applicationValues) {
    const application = parseAgainstSchema(
      sample,
      "Application",
      contract,
    ) as Application;
    applications[application.job.id] = application;
  }
  return {
    jobs: jobsResponse.jobs,
    pull: jobsResponse.pull,
    scoring: jobsResponse.scoring,
    applications,
  };
}

export function load(
  jobsValue: unknown = jobsSample,
  applicationValues: readonly unknown[] = APPLICATION_SAMPLES,
  checkAgainst: OpenApiDocument = contract,
): DashboardData {
  return loadFromSamples(jobsValue, applicationValues, checkAgainst);
}

let dashboard: DashboardData | undefined;

// Parsed on first use, so a build that never shows samples keeps them out of the bundle.
export function loadDashboard(): DashboardData {
  dashboard ??= load();
  return dashboard;
}

export function applicationView(
  id: string,
  data: DashboardData = loadDashboard(),
): ApplicationView {
  const job = data.jobs.find((item) => item.id === id);
  if (job === undefined) return { kind: "unknown" };
  const application = data.applications[id];
  if (application === undefined) {
    return { kind: "list-only", job, message: MISSING_APPLICATION };
  }
  return { kind: "application", application };
}

// The invented profile of a sample build. Like the other samples, it is in no other build.
export function loadSampleProfile(): Profile {
  const response = parseAgainstSchema(profileSample, "ProfileResponse", contract) as ProfileResponse;
  if (response.profile === null) throw new Error("the profile sample holds no profile");
  return response.profile;
}

// The invented answers of a sample build.
export function loadSampleAnswers(): readonly AnswerEntry[] {
  return (parseAgainstSchema(answersSample, "AnswersResponse", contract) as AnswersResponse).answers;
}
