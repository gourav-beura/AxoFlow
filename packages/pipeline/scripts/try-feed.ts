// Runs the screen over a public company feed, to see what your criteria keep and drop.
// Usage: node packages/pipeline/scripts/try-feed.ts greenhouse|ashby <board> [criteria.json]
// The screen itself is Rust (examples/screen-jobs.rs). This script only fetches and reports. It needs cargo.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [platform, board, file = fileURLToPath(new URL("../criteria.example.json", import.meta.url))] = process.argv.slice(2);
if (!["greenhouse", "ashby"].includes(platform) || !board) {
  console.error("usage: try-feed.ts greenhouse|ashby <board> [criteria.json]");
  process.exit(1);
}

const url = platform === "greenhouse"
  ? `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs?content=true`
  : `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board)}`;
const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
if (!response.ok) throw new Error(`${platform} ${board}: HTTP ${response.status}`);
const { jobs } = (await response.json()) as { jobs: any[] };

const postings = jobs.map((raw) => platform === "greenhouse"
  ? { title: raw.title, company: board, url: raw.absolute_url, location: raw.location?.name, description: raw.content, postedAt: Date.parse(raw.first_published) || undefined }
  : { title: raw.title, company: board, url: raw.jobUrl, location: raw.location, description: raw.descriptionPlain, postedAt: Date.parse(raw.publishedAt) || undefined });

const { criteria, profile } = JSON.parse(readFileSync(file, "utf8"));
const rustPath = fileURLToPath(new URL("../Cargo.toml", import.meta.url));

// One Rust run screens every posting, in order. A failed run stops the script with the Rust error.
let results: { urlKey: string; pass: boolean; by: string; reason: string; score: number | null }[];
try {
  const stdout = execFileSync(
    "cargo",
    ["run", "--quiet", "--locked", "--manifest-path", rustPath, "--example", "screen-jobs"],
    { input: JSON.stringify({ criteria, profile, jobs: postings }), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] },
  );
  results = JSON.parse(stdout);
} catch (error: any) {
  // The Rust error names the section that failed (criteria, profile or jobs). Name the file too, since
  // criteria and profile come from it.
  console.error(`screen failed (criteria file: ${file}): ${error.stderr?.toString() || error.message}`);
  process.exit(1);
}

// Keeps the last posting for each key, in the place where the key first appeared.
const unique = [...new Map(results.map((result, index) => [result.urlKey, index])).values()];
const reasons = new Map<string, { count: number; examples: string[] }>();
const kept: string[] = [];
for (const index of unique) {
  const job = postings[index];
  const result = results[index];
  if (result.pass) kept.push(`${result.score}  ${job.title}  [${job.location ?? "no location"}]`);
  else {
    const entry = reasons.get(result.reason) ?? { count: 0, examples: [] };
    entry.count += 1;
    if (entry.examples.length < 2) entry.examples.push(`${job.title} [${job.location ?? "no location"}]`);
    reasons.set(result.reason, entry);
  }
}

console.log(`${board}: ${unique.length} postings, ${kept.length} kept`);
for (const [reason, { count, examples }] of [...reasons].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`  dropped ${count}: ${reason}   e.g. ${examples.join(" | ")}`);
}
for (const line of kept.sort().reverse().slice(0, 12)) console.log(`  kept ${line}`);
