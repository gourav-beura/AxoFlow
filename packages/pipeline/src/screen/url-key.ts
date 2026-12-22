const TRACKING = /^(utm_.*|gh_src|lever-(source|origin)(\[\])?|fbclid|gclid|msclkid|mc_cid|mc_eid|trk|trackingid)$/i;
const BOARD_TRACKING = /^(ref|src|source)$/i;
const JOB_BOARDS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com)$/;

/**
 * One key per posting. It strips too little rather than too much: two keys for one job
 * is a duplicate to notice, one key for two jobs silently loses a job.
 */
export function urlKey(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return raw.trim();
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^boards\.greenhouse\.io$/, "job-boards.greenhouse.io");
  const path = url.pathname.replace(/\/+$/, "").replace(/\/(apply|application)$/i, "");

  // Workday repeats a posting under locale and city segments; the trailing requisition ID does not change.
  if (host.endsWith(".myworkdayjobs.com")) {
    const match = path.match(/^(?:\/[a-z]{2}-[A-Z]{2})?\/([^/]+)\/job\/(?:.*\/)?[^/]*_([^/_]*\d[^/_]*)$/);
    if (match) return `${host}/${match[1]}/${match[2]}`;
  }

  const onBoard = JOB_BOARDS.test(host);
  const query = [...url.searchParams]
    .filter(([name]) => !TRACKING.test(name) && !(onBoard && BOARD_TRACKING.test(name)))
    .map(([name, value]) => `${name}=${value}`)
    .sort()
    .join("&");
  return host + path + (query ? `?${query}` : "");
}
