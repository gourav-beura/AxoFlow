// The fast tests of the dev backend's deploy scripts, part of `npm run check`. They run the scripts against a temporary
// folder, with stubs for Docker and Tailscale that record their calls, so nothing on this machine is changed. The slow
// container checks are in scripts/check-deploy.mjs (`npm run check:deploy`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { IMAGE as POSTGRES_IMAGE } from "../with-test-db.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const deploy = path.join(repo, "deploy");
const read = (file) => readFileSync(path.join(repo, file), "utf8");

async function withRoot(fn) {
  const root = mkdtempSync(path.join(os.tmpdir(), "axoflow deploy test "));
  try {
    return await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// A stub command that appends its arguments to a log and answers as the script expects.
function stub(root, name, body, logName = name) {
  const file = path.join(root, "bin", name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/usr/bin/env bash\necho "$*" >>"${path.join(root, `${logName}.log`)}"\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

let stubCount = 0;

// Each call makes its own stub file, so a later call cannot replace an earlier one that a test still uses.
function dockerStub(root, { volumeExists = false, dumpFails = false, containerExists = false } = {}) {
  stubCount += 1;
  return stub(
    root,
    `docker-${stubCount}`,
    `case "$*" in
  info*) exit 0 ;;
  "volume inspect"*) exit ${volumeExists ? 0 : 1} ;;
  "container inspect"*) exit ${containerExists ? 0 : 1} ;;
  *pg_dump*) ${dumpFails ? "echo dump failed >&2; exit 1" : "echo DUMP-BYTES"} ;;
  *pg_restore*) cat >/dev/null; exit 0 ;;
  *) exit 0 ;;
esac`,
    "docker",
  );
}

const tailscaleStub = (root) => stub(root, "tailscale", "exit 0", "tailscale");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function setupEnv(root, extra = {}) {
  const base = {
    PATH: process.env.PATH,
    HOME: root,
    AXOFLOW_ROOT: root,
    AXOFLOW_MACHINE: "x86_64",
    AXOFLOW_DOCKER: dockerStub(root),
    AXOFLOW_TAILSCALE: tailscaleStub(root),
    AXOFLOW_CRON_FILE: path.join(root, "crontab.txt"),
    AXOFLOW_DB_CONTAINER: "unit-db",
    AXOFLOW_BACKEND_CONTAINER: "unit-backend",
    AXOFLOW_DB_VOLUME: "unit-volume",
    AXOFLOW_PROJECT: "unit-project",
    AXOFLOW_IMAGE_REPO: "unit-backend",
  };
  return { ...base, ...extra };
}

function runSetup(args, env) {
  return spawnSync("bash", [path.join(deploy, "backend-setup.sh"), ...args], { encoding: "utf8", env });
}

async function ports() {
  return { db: await freePort(), backend: await freePort() };
}

test("every deploy script is valid bash and the environment script is sourced by each", () => {
  for (const name of ["backend-setup.sh", "backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-env.sh"]) {
    const result = spawnSync("bash", ["-n", path.join(deploy, name)], { encoding: "utf8" });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    if (name !== "backend-env.sh") {
      assert.match(read(`deploy/${name}`), /source "\$script_dir\/backend-env\.sh"/, name);
    }
  }
});

test("prod is refused with a message that it is not set up yet, and only dev loads", () => {
  const load = (env) =>
    spawnSync("bash", ["-c", `source "${path.join(deploy, "backend-env.sh")}"; axoflow_backend_load "${env}" || exit 1; echo "$AXOFLOW_DIR"`], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, AXOFLOW_ROOT: "/x" },
    });
  const prod = load("prod");
  assert.notEqual(prod.status, 0);
  assert.match(prod.stderr, /prod is not set up yet/);
  const dev = load("dev");
  assert.equal(dev.status, 0, dev.stderr);
  assert.equal(dev.stdout.trim(), "/x/dev/backend");
  assert.notEqual(load("staging").status, 0);
});

test("the values name the server's ports, the tailnet name and the Postgres image digest", () => {
  const env = read("deploy/backend-env.sh");
  assert.match(env, /AXOFLOW_BACKEND_PORT:-8111/);
  assert.match(env, /AXOFLOW_DB_PORT:-8121/);
  assert.match(env, /AXOFLOW_TAILNET_PORT:-8444/);
  assert.match(env, /AXOFLOW_TAILNET_HOST:-cephilab\.tail6bc98a\.ts\.net/);
  assert.ok(env.includes(POSTGRES_IMAGE), "the database image is the one scripts/with-test-db.mjs uses");
});

test("setup without --apply prints its plan and changes nothing", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const env = setupEnv(root, { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) });
    const result = runSetup(["dev"], env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Nothing was changed/);
    assert.match(result.stdout, /volume\s+create the external volume unit-volume/);
    assert.match(result.stdout, /tailscale serve --bg --https=8444/);
    assert.equal(existsSync(path.join(root, "dev")), false, "no folder is made");
    assert.equal(existsSync(path.join(root, "crontab.txt")), false, "no cron entry is written");
    assert.equal(existsSync(path.join(root, "tailscale.log")) && readFileSync(path.join(root, "tailscale.log"), "utf8").includes("serve --bg"), false, "Tailscale is not changed");
    assert.equal(existsSync(path.join(root, "docker.log")) && readFileSync(path.join(root, "docker.log"), "utf8").includes("volume create"), false);
  });
});

test("setup --apply writes the secrets, the scripts, the volume, one cron entry and HTTPS 8444 only, and a second run keeps them", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const env = setupEnv(root, { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) });
    const first = runSetup(["dev", "--apply"], env);
    assert.equal(first.status, 0, first.stderr);
    const installed = path.join(root, "dev", "backend");
    for (const name of ["backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-env.sh", "backend.compose.yml"]) {
      assert.ok(existsSync(path.join(installed, name)), name);
    }
    for (const name of ["db.env", "backend.env"]) {
      assert.equal(statSync(path.join(installed, name)).mode & 0o777, 0o600, name);
    }
    const backendEnv = readFileSync(path.join(installed, "backend.env"), "utf8");
    const token = backendEnv.match(/^AXOFLOW_TOOLS_TOKEN=(.*)$/m)[1];
    assert.ok(token.length >= 32 && /^[A-Za-z0-9]+$/.test(token), "the token is long and letters and digits");
    assert.match(backendEnv, new RegExp(`AXOFLOW_TOOLS_HOSTS=cephilab\\.tail6bc98a\\.ts\\.net:8444`));
    assert.match(backendEnv, new RegExp(`AXOFLOW_TOOLS_ADDR=127\\.0\\.0\\.1:${backend}`));
    assert.ok(!first.stdout.includes(token), "the token is not printed");
    const cron = readFileSync(path.join(root, "crontab.txt"), "utf8");
    assert.equal(cron.match(/axoflow-backend-dev nightly backup/g).length, 1);
    const tailscale = readFileSync(path.join(root, "tailscale.log"), "utf8");
    assert.match(tailscale, new RegExp(`serve --bg --https=8444 http://127\\.0\\.0\\.1:${backend}`));
    assert.doesNotMatch(tailscale, /443/);
    assert.ok(readFileSync(path.join(root, "docker.log"), "utf8").includes("volume create"));
    assert.ok(existsSync(path.join(installed, "setup-done")));

    const second = runSetup(["dev", "--apply"], { ...env, AXOFLOW_DOCKER: dockerStub(root, { volumeExists: true }) });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(path.join(installed, "backend.env"), "utf8"), backendEnv, "secrets are kept");
    assert.equal(readFileSync(path.join(root, "crontab.txt"), "utf8"), cron, "no second cron entry");
    assert.equal(readFileSync(path.join(root, "docker.log"), "utf8").split("volume create").length - 1, 1, "the volume is created once");
  });
});

test("setup stops, names the problem and changes nothing when a need is missing", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const base = { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) };

    const wrongCpu = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_MACHINE: "arm64" }));
    assert.notEqual(wrongCpu.status, 0);
    assert.match(wrongCpu.stderr, /x86_64/);

    const noTailscale = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_TAILSCALE: path.join(root, "nope") }));
    assert.notEqual(noTailscale.status, 0);
    assert.match(noTailscale.stderr, /nope is not installed/);

    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(backend, "127.0.0.1", resolve));
    try {
      const busy = runSetup(["dev", "--apply"], setupEnv(root, base));
      assert.notEqual(busy.status, 0);
      assert.match(busy.stderr, new RegExp(`port ${backend}`));
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }

    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was created by the refusals");
    assert.equal(existsSync(path.join(root, "tailscale.log")), false);
  });
});

test("setup refuses a volume whose secrets are missing, and names the one secrets file that is missing", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const base = { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) };
    const installed = path.join(root, "dev", "backend");
    mkdirSync(installed, { recursive: true });

    const orphan = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_DOCKER: dockerStub(root, { volumeExists: true }) }));
    assert.notEqual(orphan.status, 0);
    assert.match(orphan.stderr, /new credentials would not open it/);

    writeFileSync(path.join(installed, "db.env"), "POSTGRES_PASSWORD=x\n");
    const oneFile = runSetup(["dev", "--apply"], setupEnv(root, base));
    assert.notEqual(oneFile.status, 0);
    assert.match(oneFile.stderr, /backend\.env is missing/);
  });
});

test("the Compose file publishes Postgres on loopback only, and the backend publishes nothing", () => {
  const compose = read("deploy/backend.compose.yml");
  const [, backendBlock = ""] = compose.split(/^  backend:/m);
  const dbBlock = compose.split(/^  backend:/m)[0];
  assert.match(dbBlock, /"127\.0\.0\.1:\$\{AXOFLOW_DB_PORT\}:5432"/);
  assert.doesNotMatch(backendBlock, /^\s+ports:/m, "the backend publishes no port");
  assert.match(backendBlock, /AXOFLOW_TOOLS_ADDR: "127\.0\.0\.1:\$\{AXOFLOW_BACKEND_PORT\}"/);
  assert.match(backendBlock, /network_mode: \$\{AXOFLOW_BACKEND_NETWORK_MODE\}/);
  assert.equal(compose.match(/restart: unless-stopped/g).length, 2);
  assert.equal(compose.match(/no-new-privileges:true/g).length, 2);
  assert.match(backendBlock, /read_only: true/);
  assert.match(backendBlock, /cap_drop:\n\s+- ALL/);
  assert.match(backendBlock, /stop_grace_period: 20s/);
  assert.equal(compose.match(/max-size: "10m"/g).length, 2, "both containers limit their log size");
  assert.match(compose, /volumes:\n\s+axoflow-db:\n\s+external: true\n\s+name: \$\{AXOFLOW_DB_VOLUME\}/);
  assert.match(compose, /image: \$\{AXOFLOW_DB_IMAGE\}/);
  assert.doesNotMatch(compose, /forgejo_forgejo|^\s+networks:/m, "no container joins the Forgejo network");
  assert.doesNotMatch(compose, /AXOFLOW_TOOLS_TOKEN|POSTGRES_PASSWORD/);
});

test("the image runs as a non-root user, is pinned by digest, builds locked and carries the revision label", () => {
  const file = read("deploy/backend.Dockerfile");
  assert.match(file, /FROM \$\{RUST_IMAGE\} AS build/);
  assert.match(file, /ARG RUST_IMAGE=\S+@sha256:[0-9a-f]{64}/);
  assert.match(file, /ARG RUNTIME_IMAGE=\S+@sha256:[0-9a-f]{64}/);
  assert.match(file, /cargo build --release --locked -p axoflow-backend/);
  assert.match(file, /^USER axoflow$/m);
  assert.match(file, /org\.opencontainers\.image\.revision="\$\{COMMIT\}"/);
  assert.doesNotMatch(file, /^ENV\s/m, "no ENV holds a value");
  assert.doesNotMatch(file, /TOKEN|PASSWORD/);
});

test("the build context admits only what the workspace builds", () => {
  const lines = read(".dockerignore").split("\n").filter((line) => line.trim() && !line.startsWith("#"));
  assert.equal(lines[0], "*", "everything is excluded first");
  for (const secret of [".env", "private", ".git", ".cephi", "node_modules", "target"]) {
    assert.ok(!lines.some((line) => line.startsWith("!") && line.slice(1).split("/")[0] === secret), `${secret} is not admitted`);
  }
});

test("the deploy refuses a commit that is not a full SHA and a setup that is not applied, changing nothing", async () => {
  await withRoot((root) => {
    const env = setupEnv(root);
    const badCommit = spawnSync("bash", [path.join(deploy, "backend-deploy.sh"), "dev", "main"], { encoding: "utf8", env });
    assert.equal(badCommit.status, 2);
    const noSetup = spawnSync("bash", [path.join(deploy, "backend-deploy.sh"), "dev", "a".repeat(40)], { encoding: "utf8", env: { ...env, AXOFLOW_DIR: path.join(root, "dev", "backend") } });
    assert.notEqual(noSetup.status, 0);
    assert.match(noSetup.stderr, /setup is not applied/);
    assert.equal(existsSync(path.join(root, "docker.log")), false, "Docker is not called");
  });
});

test("a backup that fails leaves the older backups and no partial file", async () => {
  await withRoot((root) => {
    const backups = path.join(root, "dev", "backend", "backups");
    mkdirSync(backups, { recursive: true });
    writeFileSync(path.join(backups, "nightly-20260101T000000Z.dump"), "old");
    const env = setupEnv(root, { AXOFLOW_DOCKER: dockerStub(root, { dumpFails: true, containerExists: true }), AXOFLOW_DIR: path.join(root, "dev", "backend") });
    const result = spawnSync("bash", [path.join(deploy, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /backup failed/);
    assert.deepEqual(readdirSync(backups), ["nightly-20260101T000000Z.dump"]);
    assert.equal(existsSync(path.join(backups, ".partial-nightly-")), false);
  });
});

test("a successful backup is written with mode 600 and keeps the newest 14 nightly and 10 pre-change files", async () => {
  await withRoot((root) => {
    const installed = path.join(root, "dev", "backend");
    const backups = path.join(installed, "backups");
    mkdirSync(backups, { recursive: true });
    for (let day = 1; day <= 16; day += 1) {
      writeFileSync(path.join(backups, `nightly-202601${String(day).padStart(2, "0")}T000000Z.dump`), "old");
    }
    for (let day = 1; day <= 11; day += 1) {
      writeFileSync(path.join(backups, `pre-change-202601${String(day).padStart(2, "0")}T000000Z.dump`), "old");
    }
    const before = new Set(readdirSync(backups));
    const env = setupEnv(root, { AXOFLOW_DOCKER: dockerStub(root, { containerExists: true }), AXOFLOW_DIR: installed });
    const result = spawnSync("bash", [path.join(deploy, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    const files = readdirSync(backups).sort();
    assert.equal(files.filter((name) => name.startsWith("nightly-")).length, 14);
    assert.equal(files.filter((name) => name.startsWith("pre-change-")).length, 10);
    assert.ok(!files.includes("nightly-20260101T000000Z.dump"), "the oldest nightly file is removed");
    const written = files.find((name) => name.startsWith("nightly-") && !before.has(name)) ?? "";
    assert.ok(written, "the new file has today's stamp");
    assert.equal(statSync(path.join(backups, written)).mode & 0o777, 0o600);
    assert.equal(readFileSync(path.join(backups, written), "utf8"), "DUMP-BYTES\n");
  });
});

test("the nightly backup runs from cron and the restore takes a safety backup first", () => {
  const restore = read("deploy/backend-restore.sh");
  assert.match(restore, /AXOFLOW_LOCK_HELD=1 "\$script_dir\/backend-backup\.sh" dev pre-change/);
  assert.match(restore, /pg_restore --list/);
  assert.match(restore, /ALTER DATABASE \\"\$AXOFLOW_DB_NAME\\" RENAME TO/);
  const deployScript = read("deploy/backend-deploy.sh");
  assert.match(deployScript, /AXOFLOW_LOCK_HELD=1 "\$script_dir\/backend-backup\.sh" dev pre-change/);
  assert.match(deployScript, /the database was NOT restored/);
  assert.match(deployScript, /sha256_check|axoflow_sha256_check "\$AXOFLOW_DIR\/incoming\/scripts\.sha256"/);
  assert.doesNotMatch(deployScript, /-H "Authorization: Bearer \$/, "the token is not written into an argument");
});

test("the deploy and restore scripts do not use flock or GNU-only options that macOS lacks", () => {
  for (const name of ["backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-setup.sh", "backend-env.sh"]) {
    assert.doesNotMatch(read(`deploy/${name}`), /\bflock\b|readarray|mapfile|declare -A/, name);
  }
});
