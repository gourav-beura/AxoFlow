import { createContext } from "react";

// The account that is logged in, for the parts of a page that depend on it. A sample build has none.
export type Account = {
  readonly email: string;
  // The first account: the jobs AxoFlow finds are its jobs.
  readonly hasJobs: boolean;
  // False when the server did not say that the session ended.
  readonly logOut: () => Promise<boolean>;
};

export const SessionContext = createContext<Account | undefined>(undefined);

export const NO_JOBS_MESSAGE = "AxoFlow finds jobs for the first account only, for now.";
