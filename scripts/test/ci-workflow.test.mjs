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
