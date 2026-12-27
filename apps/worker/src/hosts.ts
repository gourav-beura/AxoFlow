// The only hosts the worker's browser may reach (docs/adr/0062-live-filling.md). The lists are code: a test passes its
// own list to the constructor, and no environment variable can widen the real one.

export interface Hosts {
  /** The scheme a form's address must have. */
  readonly scheme: "https:" | "http:";
  /** Hosts a form may be opened on. */
  readonly form: readonly string[];
  /** Every host the browser may resolve. `*.name` is any name under `name`. */
  readonly allowed: readonly string[];
  /** Hosts whose frames are CAPTCHAs. */
  readonly captcha: readonly string[];
  /** Hosts that serve a check. Known only to recognise one: none of them is allowed. */
  readonly checks: readonly string[];
  /** The only addresses a request that is not GET, HEAD or OPTIONS may go to. */
  readonly post: readonly { readonly host: string; readonly path: string }[];
  /** Names that a test points at its own server. Empty in production. */
  readonly map: Readonly<Record<string, string>>;
}

const CAPTCHA = [
  "www.google.com",
  "www.gstatic.com",
  "www.recaptcha.net",
  "challenges.cloudflare.com",
  "hcaptcha.com",
  "*.hcaptcha.com",
];

export const REAL_HOSTS: Hosts = {
  scheme: "https:",
  form: ["job-boards.greenhouse.io"],
  allowed: [
    "job-boards.greenhouse.io",
    "boards.greenhouse.io",
    "*.cdn.greenhouse.io",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    ...CAPTCHA,
  ],
  captcha: CAPTCHA,
  checks: ["*.arkoselabs.com", "*.funcaptcha.com", "*.captcha-delivery.com", "*.px-cloud.net"],
  post: [
    { host: "www.google.com", path: "/recaptcha/" },
    { host: "www.recaptcha.net", path: "/recaptcha/" },
    { host: "challenges.cloudflare.com", path: "/" },
    { host: "hcaptcha.com", path: "/" },
    { host: "*.hcaptcha.com", path: "/" },
  ],
  map: {},
};

export function matches(host: string, pattern: string): boolean {
  return pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern;
}

export function listed(host: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matches(host, pattern));
}

/** Chromium's `--host-resolver-rules`: everything off the list does not resolve. */
export function resolverRules(hosts: Hosts): string {
  return [
    ...Object.entries(hosts.map).map(([name, address]) => `MAP ${name} ${address}`),
    "MAP * ^NOTFOUND",
    ...hosts.allowed.filter((name) => !(name in hosts.map)).map((name) => `EXCLUDE ${name}`),
  ].join(", ");
}

function isAddress(host: string): boolean {
  return host.startsWith("[") || /^[0-9.]+$/.test(host);
}

/** Whether the browser may send this request at all. */
export function requestAllowed(hosts: Hosts, method: string, url: string): boolean {
  const parsed = parse(url);
  if (parsed === null) return false;
  if (parsed.protocol === "data:" || parsed.protocol === "blob:") return method === "GET";
  if (parsed.protocol !== "https:" && parsed.protocol !== hosts.scheme) return false;
  if (isAddress(parsed.hostname) || !listed(parsed.hostname, hosts.allowed)) return false;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  return hosts.post.some((rule) => matches(parsed.hostname, rule.host) && parsed.pathname.startsWith(rule.path));
}

export function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function isCaptchaUrl(hosts: Hosts, url: string): boolean {
  const parsed = parse(url);
  return parsed !== null && listed(parsed.hostname, hosts.captcha);
}

/** Whether a fill may open this address. */
export function isFormAddress(hosts: Hosts, url: string): boolean {
  const parsed = parse(url);
  return parsed !== null && parsed.protocol === hosts.scheme && hosts.form.includes(parsed.hostname);
}
