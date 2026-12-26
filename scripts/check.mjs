// Repo checks with no dependencies: relative markdown links resolve and skill files are well formed.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.md"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((file) => file && existsSync(file));

const errors = [];

for (const file of files) {
  const text = readFileSync(file, "utf8");
  const prose = text.replace(/```[\s\S]*?```/g, "");

  for (const [, target] of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^([a-z]+:|#)/i.test(target)) continue;
    const resolved = path.join(path.dirname(file), target.split("#")[0]);
    if (!existsSync(resolved)) errors.push(`${file}: broken link ${target}`);
  }

  if (path.basename(file) !== "SKILL.md") continue;
  const front = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  const dir = path.basename(path.dirname(file));
  if (front.match(/^name:\s*(\S+)\s*$/m)?.[1] !== dir) errors.push(`${file}: frontmatter name must be "${dir}"`);
  if (!/^description:\s*\S/m.test(front)) errors.push(`${file}: frontmatter needs a description`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`ok: ${files.length} markdown files checked`);
