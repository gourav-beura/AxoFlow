// The report for one board: the header, the dropped reasons with counts and two examples each, and up to twelve
// kept postings. A URL key that repeats counts once, with the last posting for that key.

// One screened posting, as the Rust example writes it (camelCase JSON).
export type Row = {
  title: string;
  location: string | null;
  urlKey: string;
  pass: boolean;
  by: string;
  reason: string;
  score: number | null;
};

export function reportLines(board: string, rows: Row[]): string[] {
  // Keeps the last row for each key, in the place where the key first appeared.
  const unique = [...new Map(rows.map((row, index) => [row.urlKey, index])).values()];
  const reasons = new Map<string, { count: number; examples: string[] }>();
  const kept: string[] = [];
  for (const index of unique) {
    const row = rows[index];
    if (!row) continue;
    const place = row.location ?? "no location";
    if (row.pass) kept.push(`${row.score}  ${row.title}  [${place}]`);
    else {
      const entry = reasons.get(row.reason) ?? { count: 0, examples: [] };
      entry.count += 1;
      if (entry.examples.length < 2) entry.examples.push(`${row.title} [${place}]`);
      reasons.set(row.reason, entry);
    }
  }

  const lines = [`${board}: ${unique.length} postings, ${kept.length} kept`];
  for (const [reason, { count, examples }] of [...reasons].sort((a, b) => b[1].count - a[1].count)) {
    lines.push(`  dropped ${count}: ${reason}   e.g. ${examples.join(" | ")}`);
  }
  for (const line of kept.sort().reverse().slice(0, 12)) lines.push(`  kept ${line}`);
  return lines;
}
