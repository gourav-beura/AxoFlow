export interface Job {
  title: string;
  company: string;
  url: string;
  location?: string;
  /** Plain text or HTML. */
  description?: string;
  /** Epoch milliseconds. */
  postedAt?: number;
  salary?: { min?: number; max?: number; currency?: string };
}

/** What the user is looking for. */
export interface Criteria {
  titles?: {
    /** A title must match one of these, if any are given. */
    include?: string[];
    exclude?: string[];
    /** Roles wanted most, and close alternatives. Used by the pre-score. */
    targets?: string[];
    adjacent?: string[];
  };
  locations?: { alwaysAllow?: string[]; block?: string[]; allow?: string[] };
  excludeCompanies?: string[];
  maxAgeDays?: number;
  /** Drop postings that require more years than this. */
  maxRequiredYears?: number;
  minSalary?: { amount: number; currency: string };
  prescoreThreshold?: number;
}

/** Facts about the applicant. */
export interface Profile {
  skills?: string[];
  years?: number;
  stretchYears?: number;
  needsSponsorship?: boolean;
}
