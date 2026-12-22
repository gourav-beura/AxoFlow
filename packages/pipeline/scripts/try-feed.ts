// Runs the screen over a public company feed, to see what your criteria keep and drop.
// Usage: node packages/pipeline/scripts/try-feed.ts greenhouse|ashby <board> [criteria.json]
import { readFileSync } from "node:fs";
import { screen, urlKey, type Job } from "../src/screen/index.ts";

const [platform, board, file = new URL("../criteria.example.json", import.meta.url)] = process.argv.slice(2);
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

const postings: Job[] = jobs.map((raw) => platform === "greenhouse"
  ? { title: raw.title, company: board, url: raw.absolute_url, location: raw.location?.name, description: raw.content, postedAt: Date.parse(raw.first_published) || undefined }
  : { title: raw.title, company: board, url: raw.jobUrl, location: raw.location, description: raw.descriptionPlain, postedAt: Date.parse(raw.publishedAt) || undefined });
const unique = [...new Map(postings.map((job) => [urlKey(job.url), job])).values()];

const { criteria, profile } = JSON.parse(readFileSync(file, "utf8"));
const reasons = new Map<string, { count: number; examples: string[] }>();
const kept: string[] = [];
for (const job of unique) {
  const result = screen(job, criteria, profile);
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
