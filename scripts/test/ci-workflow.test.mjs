import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const workflow = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.github/workflows/ci.yml"),
  "utf8",
);

test("CI runs on GitHub-hosted Ubuntu and checks pull requests", () => {
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.doesNotMatch(workflow, /self-hosted/);
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /npm run check:repo/);
});

// Every job by name, with its own lines. The jobs that are not deploys are the checks.
const jobs = Object.fromEntries(
  workflow
    .split(/^jobs:\n/m)[1]
    .split(/^(?= {2}[\w-]+:\n)/m)
    .map((block) => [block.match(/^ {2}([\w-]+):/)[1], block]),
);
const checkJobs = Object.keys(jobs).filter((name) => !name.startsWith("deploy"));
const checks = checkJobs.map((name) => jobs[name]).join("");

function waitsForEveryCheck(job) {
  const needs = job.match(/^ {4}needs: \[(.*)\]$/m)?.[1].split(",").map((name) => name.trim()) ?? [];
  assert.deepEqual([...needs].sort(), [...checkJobs].sort());
}

test("deploys run only after every check, on dev and main, through Tailscale", () => {
  waitsForEveryCheck(jobs.deploy);
  waitsForEveryCheck(jobs["deploy-backend"]);
  assert.match(workflow, /refs\/heads\/dev/);
  assert.match(workflow, /refs\/heads\/main/);
  assert.match(workflow, /tailscale\/github-action@v4/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /\/job-dev\//);
  assert.match(workflow, /\/jobs\//);
});

test("the deploy job installs npm dependencies before packing", () => {
  const deploy = workflow.split(/^ {2}deploy:/m)[1] ?? "";
  const ciIndex = deploy.indexOf("npm ci");
  const packIndex = deploy.indexOf("pack-site.mjs");
  assert.ok(ciIndex !== -1, "deploy job must run npm ci");
  assert.ok(packIndex !== -1, "deploy job must pack the site");
  assert.ok(ciIndex < packIndex, "npm ci must run before pack-site");
});

test("the container checks run in a check job, so a pull request cannot pass without them", () => {
  assert.match(checks, /npm run check:deploy/);
});

test("CI runs every part of npm run check, the two test parts with coverage", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const parts = scripts.check.split("&&").map((part) => part.trim().replace("npm run ", ""));
  assert.ok(parts.length >= 5, "npm run check is made of named parts");
  const inCoverage = { "check:js": "coverage:js", "check:rust": "coverage:rust" };
  for (const part of parts) {
    assert.match(checks, new RegExp(`npm run ${inCoverage[part] ?? part}(?![\\w:-])`), part);
  }
});

test("deploy-backend runs only for a push to dev or a manual run on dev, after every check, and waits for nothing else", () => {
  const job = workflow.split(/^ {2}deploy-backend:/m)[1]?.split(/^ {2}deploy:/m)[0] ?? "";
  assert.ok(job.length > 0, "deploy-backend job exists");
  assert.match(job, /if: github\.ref == 'refs\/heads\/dev' && \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\)/);
  assert.doesNotMatch(job, /pull_request|refs\/heads\/main/);
  assert.match(job, /runs-on: ubuntu-latest/);
  assert.match(job, /environment: dev/);
  assert.match(job, /cancel-in-progress: false/);
  assert.doesNotMatch(job, /self-hosted/);
  assert.doesNotMatch(job, /docker push|registry|ghcr\.io/i, "the image is sent over SSH, with no registry");
  assert.match(job, /StrictHostKeyChecking=yes/);
  assert.doesNotMatch(job, /StrictHostKeyChecking=no|accept-new/);
  assert.match(job, /deploy\/backend\.Dockerfile/);
  assert.match(job, /backend-deploy\.sh dev \$\{GITHUB_SHA\}/);
  assert.match(job, /tags: tag:ci/);
  assert.match(job, /tailscale\/github-action@v4/);
  assert.doesNotMatch(job, /TOKEN=|POSTGRES_PASSWORD=/);
});

test("the site deploy publishes prod only, from main, and does not wait for the backend", () => {
  const site = workflow.split(/^ {2}deploy:/m)[1] ?? "";
  assert.doesNotMatch(site, /deploy-backend/);
  assert.match(site, /^ {4}if: github\.event_name != 'pull_request' && github\.ref == 'refs\/heads\/main'$/m);
  assert.doesNotMatch(site, /refs\/heads\/dev|job-dev|\bdev\b/);
  assert.match(site, /pack-site\.mjs --environment prod /);
  assert.match(site, /rsync -az --delete .* dist\/site\/ .*\/home\/cephi\/axoflow\/prod\/site\//);
  assert.match(site, /ensure\.sh prod"/);
  assert.match(site, /curl -fsS "https:\/\/\$\{CEPHI_HOST\}\/jobs\/release\.json"/);
});

test("the deploy-backend job checks that setup was applied before it sends the image, and says what to run", () => {
  const job = workflow.split(/^ {2}deploy-backend:/m)[1]?.split(/^ {2}deploy:/m)[0] ?? "";
  const check = job.indexOf("setup-done");
  const send = job.indexOf("docker save");
  assert.ok(check !== -1, "the job tests for the setup marker");
  assert.ok(check < send, "the test runs before anything is sent");
  assert.match(job, /backend-setup\.sh dev --apply/, "the message names the command to run");
  assert.match(job, /test -d \$remote/, "the incoming folder is checked too");
});

// Runs the send step's script with stubs for ssh, docker and sha256sum, in a temporary home.
function runSendStep(sshBody) {
  const step = workflow.split("- name: Send the image and the scripts' manifest")[1].split("- name: Deploy the backend")[0];
  const script = step.split("run: |\n")[1].replace(/^ {10}/gm, "");
  const root = mkdtempSync(path.join(os.tmpdir(), "axoflow ci step "));
  try {
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    for (const [name, body] of [["ssh", sshBody], ["docker", "echo image"], ["sha256sum", "echo sum"]]) {
      writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(path.join(bin, name), 0o755);
    }
    mkdirSync(path.join(root, "deploy"));
    writeFileSync(path.join(root, "step.sh"), `[[ "$(command -v ssh)" == "${bin}/ssh" ]] || exit 99\n${script}`);
    return spawnSync("bash", ["-e", "step.sh"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, RUNNER_TEMP: root, GITHUB_SHA: "a".repeat(40), CEPHI_HOST: "host.invalid", CEPHI_SSH_KEY: "k", CEPHI_KNOWN_HOSTS: "h" },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a failed SSH connection is reported as one, not as a missing setup", () => {
  const result = runSendStep('echo "ssh: connect to host: Connection refused" >&2; exit 255');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /over SSH/);
  assert.doesNotMatch(result.stderr, /not set up|backend-setup\.sh/);
});

test("a server without the setup marker is told what to run, and a ready one is sent the image", () => {
  // The stub runs the remote test against a folder that does not exist.
  const missing = runSendStep('cmd="${@: -1}"; bash -c "$cmd"');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /backend-setup\.sh dev --apply/);
  const ready = runSendStep('cmd="${@: -1}"; [[ "$cmd" == cat* ]] && { cat >/dev/null; exit 0; }; echo ready');
  assert.equal(ready.status, 0, ready.stderr);
  // A shell start-up file on the server may print before the answer.
  const noisy = runSendStep('cmd="${@: -1}"; [[ "$cmd" == cat* ]] && { cat >/dev/null; exit 0; }; echo welcome; echo ready');
  assert.equal(noisy.status, 0, noisy.stderr);
});

// Runs the redirect check's script with a stub curl that records its arguments and answers as given.
function runRedirectStep(answer, curlStatus = 0) {
  const job = jobs["deploy-backend"];
  const script = job.split("- name: Check the /job-dev/ redirect")[1].split("run: |\n")[1].replace(/^ {10}/gm, "");
  const root = mkdtempSync(path.join(os.tmpdir(), "axoflow ci step "));
  try {
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "curl"), `#!/usr/bin/env bash\necho "$*" >>"${root}/curl.log"\nprintf '%s' '${answer}'\nexit ${curlStatus}\n`);
    chmodSync(path.join(bin, "curl"), 0o755);
    writeFileSync(path.join(root, "step.sh"), `[[ "$(command -v curl)" == "${bin}/curl" ]] || exit 99\n${script}`);
    const result = spawnSync("bash", ["-e", "step.sh"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, CEPHI_HOST: "cephilab.tail6bc98a.ts.net" },
    });
    return { ...result, curl: readFileSync(path.join(root, "curl.log"), "utf8") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the last step of deploy-backend passes only on a 302 to the dev app, and says what to run otherwise", () => {
  const job = jobs["deploy-backend"];
  assert.ok(job.indexOf("backend-deploy.sh dev") < job.indexOf("Check the /job-dev/ redirect"));
  assert.doesNotMatch(job.split("- name: Check the /job-dev/ redirect")[1], /- name:/, "it is the last step");

  const passed = runRedirectStep("302 https://cephilab.tail6bc98a.ts.net:8446/");
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.curl, /https:\/\/cephilab\.tail6bc98a\.ts\.net\/job-dev\/$/m);
  assert.doesNotMatch(passed.curl, /(^| )(-[a-zA-Z]*L|--location)( |$)/, "the redirect is not followed");

  for (const [answer, status] of [["200 ", 0], ["302 https://cephilab.tail6bc98a.ts.net:8444/", 0], ["302 https://cephilab.tail6bc98a.ts.net:8446/jobs", 0], ["000 ", 7]]) {
    const failed = runRedirectStep(answer, status);
    assert.equal(failed.status, 1, answer);
    const output = `${failed.stdout}${failed.stderr}`;
    assert.ok(output.includes(answer), output);
    assert.match(output, /backend is deployed/);
    assert.match(output, /deploy\/host-setup\.sh on cephi-server/);
  }
});

test("the check image and CI have the browser of the playwright-core version the worker names", () => {
  const file = (relative) => readFileSync(new URL(`../../${relative}`, import.meta.url), "utf8");
  const version = JSON.parse(file("apps/worker/package.json")).dependencies["playwright-core"];
  assert.match(version, /^\d+\.\d+\.\d+$/, "an exact version");
  assert.ok(file("deploy/check.Dockerfile").includes(`playwright-core@${version} install --with-deps chromium`));
  assert.match(jobs["test-js"], /playwright-core install --with-deps chromium/);
});
