// Runs `npm run check` for the current commit on cephi-server, so nothing builds or runs on this machine
// (docs/adr/0043-remote-check.md). It needs Node, git, ssh and Tailscale. Only committed work is checked.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const host = process.env.AXOFLOW_CHECK_HOST || "cephilab";
const ssh = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host];
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

if (git("status", "--porcelain") !== "") fail("commit or stash your changes first: only committed work is checked");

const local = mkdtempSync(path.join(tmpdir(), "axoflow-check-"));
let status = 1;
try {
  git("bundle", "create", "--quiet", path.join(local, "repo.bundle"), "HEAD");
  const made = spawnSync("ssh", [...ssh, "mktemp -d /tmp/axoflow-check.XXXXXXXX"], { encoding: "utf8" });
  const remote = (made.stdout ?? "").trim();
  if (made.status !== 0 || !/^\/tmp\/axoflow-check\.\w+$/.test(remote)) {
    fail(`could not reach ${host} over ssh (is Tailscale on?): ${(made.stderr ?? "").trim()}`);
  }
  const files = [path.join(local, "repo.bundle"), "deploy/check.Dockerfile", "deploy/remote-check.sh"];
  const sent = spawnSync("scp", ["-q", "-o", "BatchMode=yes", ...files, `${host}:${remote}/`], { stdio: "inherit" });
  if (sent.status !== 0) fail(`could not copy the commit to ${host}`);
  process.stdout.write(`checking ${git("rev-parse", "--short", "HEAD")} on ${host}\n`);
  status = spawnSync("ssh", [...ssh, `chmod 755 ${remote} && bash ${remote}/remote-check.sh ${remote}`], {
    stdio: "inherit",
  }).status ?? 1;
} finally {
  rmSync(local, { recursive: true, force: true });
}
process.exit(status);
