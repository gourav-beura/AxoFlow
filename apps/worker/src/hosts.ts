// The only hosts the worker's browser may reach (docs/adr/0062-live-filling.md). The lists are code: a test passes its
// own list to the constructor, and no environment variable can widen the real one.

export interface Rule {
  readonly host: string;
  readonly path: string;
}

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
  /** Hosts a GET to one path may go to, and nothing else. */
  readonly read?: readonly Rule[];
  /**
   * The one place a file may be posted to, only while `UploadWindow` is open. Its host is on no list, so nothing else
   * ever reaches it.
   */
  readonly upload?: Rule & { readonly max: number };
  /** The hosts a submit is expected to use. Only a take-over lift or the agent's timed click lets a send reach them. */
  readonly send?: readonly string[];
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
  // From the probe of one real form (`probe/greenhouse.md`).
  read: [{ host: "api-geocode-earth-proxy.greenhouse.io", path: "/v1/autocomplete" }],
  upload: { host: "grnhse-prod-jben-us-east-1.s3.amazonaws.com", path: "/", max: 1 },
  // Not verified against a real submit (docs/adr/0065-take-over.md).
  send: ["job-boards.greenhouse.io", "boards.greenhouse.io"],
  map: {},
};

export function matches(host: string, pattern: string): boolean {
  return pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern;
}

export function listed(host: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matches(host, pattern));
}

/** Every name the browser may resolve: the list, and the hosts of the two narrow rules. */
function resolved(hosts: Hosts): string[] {
  return [
    ...hosts.allowed,
    ...(hosts.read ?? []).map((rule) => rule.host),
    ...(hosts.upload === undefined ? [] : [hosts.upload.host]),
  ];
}

/** Chromium's `--host-resolver-rules`: everything off the list does not resolve. */
export function resolverRules(hosts: Hosts): string {
  return [
    ...Object.entries(hosts.map).map(([name, address]) => `MAP ${name} ${address}`),
    "MAP * ^NOTFOUND",
    ...resolved(hosts).filter((name) => !(name in hosts.map)).map((name) => `EXCLUDE ${name}`),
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
  if (isAddress(parsed.hostname)) return false;
  if (isRestricted(hosts, url)) {
    return method === "GET" && (hosts.read ?? []).some((rule) => at(parsed, rule));
  }
  if (!listed(parsed.hostname, hosts.allowed)) return false;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  return hosts.post.some((rule) => matches(parsed.hostname, rule.host) && parsed.pathname.startsWith(rule.path));
}

const at = (url: URL, rule: Rule) => url.hostname === rule.host && url.pathname === rule.path;

/** Whether the address is on a host of one of the two narrow rules, where only what a rule says may go. */
export function isRestricted(hosts: Hosts, url: string): boolean {
  const name = parse(url)?.hostname ?? "";
  return name === hosts.upload?.host || (hosts.read ?? []).some((rule) => rule.host === name);
}

/** How long the upload may take, from the moment the file is attached. */
export const UPLOAD_LIMIT = 30_000;

/** The two checks every request passes. Each counts for itself, so that both let through the same one request. */
export type Check = "browser" | "page";

/**
 * The upload exception: a POST of the attached file to the one address of the rule, from the form page's main frame,
 * from the moment the file is attached until the upload ends or the limit passes, and no more often than the rule says.
 */
export class UploadWindow {
  /** The main frame of the form's page. */
  mainFrame = "";
  private file: Buffer | null = null;
  private until = 0;
  private readonly used: Record<Check, number> = { browser: 0, page: 0 };
  private readonly hosts: Hosts;
  private readonly limit: number;

  constructor(hosts: Hosts, limit: number = UPLOAD_LIMIT) {
    this.hosts = hosts;
    this.limit = limit;
  }

  open(file: Buffer): void {
    this.file = file;
    this.until = Date.now() + this.limit;
    this.used.browser = 0;
    this.used.page = 0;
  }

  close(): void {
    this.file = null;
  }

  /** Whether a body carries the attached file. */
  holds(body: Buffer | null): boolean {
    return this.file !== null && body !== null && body.includes(this.file);
  }

  permits(check: Check, method: string, url: string, body: Buffer | null, frame: string): boolean {
    const rule = this.hosts.upload;
    const parsed = parse(url);
    if (rule === undefined || parsed === null || method !== "POST") return false;
    if (parsed.protocol !== this.hosts.scheme && parsed.protocol !== "https:") return false;
    if (!at(parsed, rule) || frame !== this.mainFrame || Date.now() > this.until) return false;
    if (!this.holds(body) || this.used[check] >= rule.max) return false;
    this.used[check] += 1;
    return true;
  }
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

const READS = ["GET", "HEAD", "OPTIONS"];

/** What left for a send host under the lift: nothing, something, or something answered with an error status. */
export type Sends = "none" | "sent" | "failed";

/**
 * The lift of a take-over (docs/adr/0065-take-over.md) or of the agent's one click (docs/adr/0079-delegated-submit-click.md):
 * while it holds, a send may go to the two hosts a submit uses, and the page may navigate there. It ends by itself at
 * the end of its lease. It also remembers what left, and the last host that was refused.
 */
export class Lift {
  /** Set once, when the user takes over, and never unset. */
  taken = false;
  /** Set for the agent's timed click, and for finish-by-hand after that click. */
  agent = false;
  sends: Sends = "none";
  blocked: string | null = null;
  private until = 0;
  private readonly hosts: Hosts;

  constructor(hosts: Hosts) {
    this.hosts = hosts;
  }

  /** Whether a take-over or the agent's click may lift a block. */
  get held(): boolean {
    return this.taken || this.agent;
  }

  get active(): boolean {
    return this.held && Date.now() < this.until;
  }

  renew(lease: number): void {
    this.until = Date.now() + lease;
  }

  stop(): void {
    this.until = 0;
  }

  private sendHost(url: string): boolean {
    const parsed = parse(url);
    if (parsed === null || (parsed.protocol !== "https:" && parsed.protocol !== this.hosts.scheme)) return false;
    return (this.hosts.send ?? []).includes(parsed.hostname);
  }

  /** Whether this request may go only because of the lift. */
  permits(method: string, url: string): boolean {
    return this.active && !READS.includes(method) && this.sendHost(url);
  }

  /** Whether the page may navigate there under the lift. */
  navigable(url: string): boolean {
    return this.active && this.sendHost(url);
  }

  /** A send that left the browser. */
  left(): void {
    if (this.sends === "none") this.sends = "sent";
  }

  /** The status that a send was answered with. */
  answered(method: string, url: string, status: number): void {
    if (!this.held || READS.includes(method) || !this.sendHost(url)) return;
    this.sends = status >= 400 ? "failed" : "sent";
  }

  /** A send that was refused because its host is none of the two. Only the name is kept. */
  refused(method: string, url: string): void {
    if (!this.held || READS.includes(method) || this.sendHost(url)) return;
    this.blocked = parse(url)?.hostname ?? null;
  }
}
