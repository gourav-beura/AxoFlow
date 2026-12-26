import { createContext } from "react";

// The account that is logged in, for the parts of a page that depend on it. A sample build has none.
export type Account = {
  readonly email: string;
  // False when the server did not say that the session ended.
  readonly logOut: () => Promise<boolean>;
};

export const SessionContext = createContext<Account | undefined>(undefined);
