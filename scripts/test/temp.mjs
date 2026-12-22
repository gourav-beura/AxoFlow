// Temporary folders for the gate's own tests. Each one is removed when the test ends, also when it fails.
// The name has a space on purpose: the checks must work in a checkout whose path has one.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function withTempDir(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "axoflow check "));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function writeFiles(root, files) {
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}
