// Request and response types come from the contract samples named in packages/api/openapi.json.
import type applicationAwaitingApproval from "../../../../packages/api/samples/application-awaiting-approval.json";
import type applicationFound from "../../../../packages/api/samples/application-found.json";
import type applicationNeedsYou from "../../../../packages/api/samples/application-needs-you.json";
import type applicationSubmitted from "../../../../packages/api/samples/application-submitted.json";
import type applicationWithYou from "../../../../packages/api/samples/application-with-you.json";
import type jobsSample from "../../../../packages/api/samples/jobs.json";

export type JobsResponse = typeof jobsSample;
export type Job = JobsResponse["jobs"][number];
export type Application =
  | typeof applicationFound
  | typeof applicationAwaitingApproval
  | typeof applicationNeedsYou
  | typeof applicationWithYou
  | typeof applicationSubmitted;

export type OpenApiDocument = {
  components: {
    schemas: { readonly [name: string]: unknown };
  };
};
