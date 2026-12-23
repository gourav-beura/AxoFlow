import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  assert.match(workflow, /npm run check/);
});

test("deploys run only after the check, on dev and main, through Tailscale", () => {
  assert.match(workflow, /needs: check/);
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

test("the container checks run in the check job, so a pull request cannot pass without them", () => {
  const check = workflow.split(/^ {2}deploy:/m)[0];
  assert.match(check, /npm run check:deploy/);
  assert.match(check, /npm run check\n/);
});

test("deploy-backend runs only for a push to dev or a manual run on dev, after the check, and waits for nothing else", () => {
  const job = workflow.split(/^ {2}deploy-backend:/m)[1]?.split(/^ {2}deploy:/m)[0] ?? "";
  assert.ok(job.length > 0, "deploy-backend job exists");
  assert.match(job, /if: github\.ref == 'refs\/heads\/dev' && \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\)/);
  assert.doesNotMatch(job, /pull_request|refs\/heads\/main/);
  assert.match(job, /needs: check/);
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

test("the site deploy keeps its behavior and does not wait for the backend", () => {
  const site = workflow.split(/^ {2}deploy:/m)[1] ?? "";
  assert.match(site, /needs: check/);
  assert.doesNotMatch(site, /deploy-backend/);
  assert.match(site, /ensure\.sh \$\{\{ steps\.target\.outputs\.name \}\}/);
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
