// The fast tests of the dev backend's deploy scripts, part of `npm run check`. They run the scripts against a temporary
// folder, with stubs for Docker, Tailscale and crontab that record their calls, so nothing on this machine is changed.
// The one exception is the Compose file, which `docker compose config` renders without starting anything. The slow
// container checks are in scripts/check-deploy.mjs (`npm run check:deploy`).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { IMAGE as POSTGRES_IMAGE } from "../with-test-db.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const deploy = path.join(repo, "deploy");
const read = (file) => readFileSync(path.join(repo, file), "utf8");
// A test that waits on a lock must fail in a minute, not in the ten minutes the lock allows.
const LIMIT_MS = 60_000;

const guard = mkdtempSync(path.join(os.tmpdir(), "axoflow guard "));
for (const name of ["docker", "tailscale", "crontab", "ssh"]) {
  writeFileSync(path.join(guard, name), `#!/usr/bin/env bash\necho "a test reached ${name} without a stub" >&2\nexit 97\n`);
  chmodSync(path.join(guard, name), 0o755);
}
const SAFE_PATH = `${guard}:${process.env.PATH}`;
after(() => rmSync(guard, { recursive: true, force: true }));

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
function dockerStub(root, { volumeExists = false, dumpFails = false, containerExists = false, containerStatus = "running", composeFails = false, dockerDown = false, imageExists = false } = {}) {
  stubCount += 1;
  return stub(
    root,
    `docker-${stubCount}`,
    `case "$*" in
  info*) exit ${dockerDown ? 1 : 0} ;;
  "compose version"*) exit ${composeFails ? 1 : 0} ;;
  "volume inspect"*) exit ${volumeExists ? 0 : 1} ;;
  "image inspect"*) exit ${imageExists ? 0 : 1} ;;
  "container inspect"*) exit ${containerExists ? 0 : 1} ;;
  inspect*State.Status*) ${containerExists ? `echo ${containerStatus}` : "exit 1"} ;;
  *pg_dump*) ${dumpFails ? "echo dump failed >&2; exit 1" : "echo DUMP-BYTES"} ;;
  *pg_restore*) cat >/dev/null; exit 0 ;;
  *) exit 0 ;;
esac`,
    "docker",
  );
}

const tailscaleStub = (root) => tailscaleWithStatus(root, {}, { name: "tailscale" });

// A Tailscale stub whose `serve status --json` prints the given configuration and exits with the given code. With
// `refuseServe` it refuses the change to Serve.
function tailscaleWithStatus(root, config, { exitCode = 0, refuseServe = false, name = "tailscale-status" } = {}) {
  const status = path.join(root, `${name}-serve.json`);
  writeFileSync(status, JSON.stringify(config));
  return stub(
    root,
    name,
    `if [[ "$*" == "serve status --json" ]]; then cat "${status}"; exit ${exitCode}; fi
if [[ "$*" == "serve status" ]]; then exit ${exitCode}; fi
${refuseServe ? 'if [[ "$1" == serve ]]; then echo "Access denied: serve config denied" >&2; exit 1; fi' : ""}
exit 0`,
    "tailscale",
  );
}

// What `serve status --json` holds for one HTTPS entry.
const httpsEntry = (port, handlers) => ({
  TCP: { [port]: { HTTPS: true } },
  Web: { [`cephilab.tail6bc98a.ts.net:${port}`]: { Handlers: handlers } },
});

// A crontab stub: `mode` is how `crontab -l` answers, and `crontab -` writes its input to a file in the root.
function crontabStub(root, mode) {
  const listing = {
    empty: `echo "no crontab for $(id -un)" >&2; exit 1`,
    io: `echo "crontab: I/O error" >&2; exit 1`,
    entries: `printf 'MAILTO=ops@example.invalid\\n0 1 * * * /usr/bin/other-job\\n'`,
    warns: `echo "crontab: warning: something on stderr" >&2; printf '0 1 * * * /usr/bin/other-job\\n'; exit 0`,
  }[mode];
  const file = path.join(root, "cronbin", "crontab");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    `#!/usr/bin/env bash\nif [[ "$1" == "-l" ]]; then ${listing}; exit; fi\ncat >"${path.join(root, "crontab-written.txt")}"\n`,
  );
  chmodSync(file, 0o755);
  return path.dirname(file);
}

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
    PATH: SAFE_PATH,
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
    AXOFLOW_MINIO_CONTAINER: "unit-minio",
    AXOFLOW_MINIO_VOLUME: "unit-minio-volume",
    AXOFLOW_MINIO_PORT: String(STORE_PORT),
    AXOFLOW_WORKER_CONTAINER: "unit-worker",
    AXOFLOW_WORKER_PORT: String(WORKER_PORT),
    // No service is installed, whatever the machine of the test has.
    AXOFLOW_SYSTEMCTL: path.join(root, "no-systemctl"),
  };
  return { ...base, ...extra };
}

// A port nothing listens on, for the file store of every setup run.
const STORE_PORT = await freePort();
const WORKER_PORT = await freePort();

// The dashboard's one login is typed on standard input when setup asks for it, so every run gets one. `input` replaces it.
const LOGIN = "dev@example.com";
function runSetup(args, env, input = `${LOGIN}\n`) {
  return spawnSync("bash", [path.join(deploy, "backend-setup.sh"), ...args], { encoding: "utf8", env, timeout: LIMIT_MS, input });
}

async function ports() {
  return { db: await freePort(), backend: await freePort() };
}

// Holds a loopback port open for the length of `fn`, so a script that checks the port sees another program on it.
async function holdPort(port, fn) {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(port, "127.0.0.1", resolve));
  try {
    return await fn();
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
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
  const other = load("staging");
  assert.notEqual(other.status, 0);
  assert.match(other.stderr, /unknown environment 'staging': only dev is set up so far/, "the message names the value that was wrong");
});

test("the values name the server's ports, the tailnet name and the Postgres image digest", () => {
  const env = read("deploy/backend-env.sh");
  assert.match(env, /AXOFLOW_BACKEND_PORT:-8111/);
  assert.match(env, /AXOFLOW_DB_PORT:-8121/);
  assert.match(env, /AXOFLOW_TAILNET_PORT:-8444/);
  assert.match(env, /AXOFLOW_DASHBOARD_PORT:-8131/);
  assert.match(env, /AXOFLOW_DASHBOARD_TAILNET_PORT:-8446/);
  assert.match(env, /AXOFLOW_TAILNET_HOST:-cephilab\.tail6bc98a\.ts\.net/);
  assert.ok(env.includes(POSTGRES_IMAGE), "the database image is the one scripts/with-test-db.mjs uses");
});

test("the Compose file, rendered for dev, resolves to loopback ports, host networking and the external volume", () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "axoflow compose test "));
  try {
    copyFileSync(path.join(deploy, "backend.compose.yml"), path.join(folder, "backend.compose.yml"));
    writeFileSync(path.join(folder, "db.env"), "");
    writeFileSync(path.join(folder, "backend.env"), "");
    writeFileSync(path.join(folder, "minio.env"), "");
    writeFileSync(path.join(folder, "worker.env"), "");
    // Nothing is typed in here: the values are the defaults axoflow_backend_load gives dev, as on the server. Only the
    // folder is moved, so the test renders a copy.
    const rendered = spawnSync(
      "bash",
      [
        "-c",
        `source "$0"; axoflow_backend_load dev || exit 1; axoflow_compose "axoflow-backend:${"0".repeat(40)}" config --format json`,
        path.join(deploy, "backend-env.sh"),
      ],
      { encoding: "utf8", timeout: LIMIT_MS, env: { PATH: process.env.PATH, HOME: process.env.HOME, AXOFLOW_DIR: folder } },
    );
    assert.equal(rendered.status, 0, rendered.stderr);
    const config = JSON.parse(rendered.stdout);
    const [db, backend] = [config.services.db, config.services.backend];
    assert.equal(config.name, "axoflow-backend-dev");
    assert.equal(db.container_name, "axoflow-db-dev");
    assert.equal(backend.container_name, "axoflow-backend-dev");
    assert.equal(db.image, POSTGRES_IMAGE);
    assert.deepEqual(db.ports.map((port) => [port.host_ip, port.published, String(port.target)]), [["127.0.0.1", "8121", "5432"]]);
    assert.equal(backend.ports, undefined, "the backend publishes no port");
    assert.equal(backend.network_mode, "host", "the backend uses the server's network, so it listens on the server's loopback");
    assert.equal(backend.environment.AXOFLOW_TOOLS_ADDR, "127.0.0.1:8111");
    assert.equal(backend.environment.AXOFLOW_TOOLS_ADDR.startsWith("127.0.0.1:"), true);
    assert.equal(config.volumes["axoflow-db"].name, "axoflow-db-dev");
    assert.equal(config.volumes["axoflow-db"].external, true, "the volume is external, so down -v keeps it");
    assert.deepEqual(db.volumes.map((volume) => [volume.source, volume.target]), [["axoflow-db", "/var/lib/postgresql"]]);
    assert.equal(backend.read_only, true);
    assert.deepEqual(backend.cap_drop, ["ALL"]);
    assert.equal(backend.stop_grace_period, "20s");
    assert.equal(db.restart, "unless-stopped");
    assert.equal(backend.restart, "unless-stopped");
    assert.ok(db.security_opt?.includes("no-new-privileges:true") && backend.security_opt?.includes("no-new-privileges:true"));
    assert.equal(db.networks && Object.keys(db.networks).join(","), "default", "Postgres joins only the default network");
    assert.equal(backend.networks, undefined, "the backend joins no network of its own");
    const store = config.services.minio;
    assert.equal(store.container_name, "axoflow-minio-dev");
    assert.match(store.image, /^cgr\.dev\/chainguard\/minio@sha256:[0-9a-f]{64}$/);
    assert.deepEqual(store.ports.map((port) => [port.host_ip, port.published, String(port.target)]), [["127.0.0.1", "8141", "9000"]]);
    assert.equal(config.volumes["axoflow-minio"].name, "axoflow-minio-dev");
    assert.equal(config.volumes["axoflow-minio"].external, true);
    assert.deepEqual(store.cap_drop, ["ALL"]);
    assert.equal(store.environment.MINIO_BROWSER, "off", "the console is off");
    assert.equal(config.services.worker, undefined, "a plain up leaves the worker alone");
    const withWorker = spawnSync(
      "bash",
      [
        "-c",
        `source "$0"; axoflow_backend_load dev || exit 1; axoflow_compose "axoflow-backend:${"0".repeat(40)}" --profile worker config --format json`,
        path.join(deploy, "backend-env.sh"),
      ],
      { encoding: "utf8", timeout: LIMIT_MS, env: { PATH: process.env.PATH, HOME: process.env.HOME, AXOFLOW_DIR: folder } },
    );
    assert.equal(withWorker.status, 0, withWorker.stderr);
    const rendering = JSON.parse(withWorker.stdout);
    const worker = rendering.services.worker;
    assert.equal(worker.image, `axoflow-worker:${"0".repeat(40)}`);
    assert.deepEqual(worker.ports.map((port) => [port.host_ip, port.published, String(port.target)]), [["127.0.0.1", "8161", "8161"]]);
    assert.deepEqual(Object.keys(worker.networks), ["worker"]);
    assert.equal(rendering.networks.worker.driver_opts["com.docker.network.bridge.name"], "axoworker0");
    assert.equal(rendering.networks.worker.enable_ipv6, false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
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
    assert.match(result.stdout, /tailscale serve --bg --https=8446 http:\/\/127\.0\.0\.1:8131/, "the plan lists the dashboard's HTTPS port");
    assert.match(result.stdout, /ask for the dashboard's one login/, "the plan says it will ask for the login");
    assert.equal(existsSync(path.join(root, "dev")), false, "no folder is made");
    assert.equal(existsSync(path.join(root, "crontab.txt")), false, "no cron entry is written");
    assert.equal(existsSync(path.join(root, "tailscale.log")) && readFileSync(path.join(root, "tailscale.log"), "utf8").includes("serve --bg"), false, "Tailscale is not changed");
    assert.equal(existsSync(path.join(root, "docker.log")) && readFileSync(path.join(root, "docker.log"), "utf8").includes("volume create"), false);
  });
});

test("setup --apply writes the secrets, the scripts, the volume, one cron entry and HTTPS 8444 and 8446 only, and a second run keeps them", async () => {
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
    assert.match(backendEnv, /^AXOFLOW_DASHBOARD_LOGIN=dev@example\.com$/m, "the dashboard login is kept in backend.env");
    assert.ok(!first.stdout.includes(token), "the token is not printed");
    assert.ok(!first.stdout.includes(LOGIN) && !first.stderr.includes(LOGIN), "the login is not printed");
    const cron = readFileSync(path.join(root, "crontab.txt"), "utf8");
    assert.equal(cron.match(/axoflow-backend-dev nightly backup/g).length, 1);
    const tailscale = readFileSync(path.join(root, "tailscale.log"), "utf8");
    assert.match(tailscale, new RegExp(`serve --bg --https=8444 http://127\\.0\\.0\\.1:${backend}`));
    assert.match(tailscale, /serve --bg --https=8446 http:\/\/127\.0\.0\.1:8131/);
    assert.doesNotMatch(tailscale, /(?<!\d)443(?!\d)/, "setup never names port 443, in any form");
    assert.ok(readFileSync(path.join(root, "docker.log"), "utf8").includes("volume create"));
    assert.ok(existsSync(path.join(installed, "setup-done")));
    assert.match(first.stdout, /https:\/\/cephilab\.tail6bc98a\.ts\.net:8444\/mcp/, "the next steps give the address");
    assert.match(first.stdout, /240 seconds/, "the next steps give the timeout");
    assert.match(first.stdout, /docs\/deploy\.md/, "the next steps point at the server checks");

    const second = runSetup(["dev", "--apply"], { ...env, AXOFLOW_DOCKER: dockerStub(root, { volumeExists: true }) }, "");
    assert.equal(second.status, 0, second.stderr);
    assert.doesNotMatch(second.stdout, /Enter the one/, "a second run asks for nothing");
    assert.equal(readFileSync(path.join(installed, "backend.env"), "utf8"), backendEnv, "secrets are kept");
    assert.equal(readFileSync(path.join(root, "crontab.txt"), "utf8"), cron, "no second cron entry");
    assert.equal(readFileSync(path.join(root, "docker.log"), "utf8").split("volume create").length - 1, 2, "each volume is created once");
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

    const busy = await holdPort(backend, () => runSetup(["dev", "--apply"], setupEnv(root, base)));
    assert.notEqual(busy.status, 0);
    assert.match(busy.stderr, new RegExp(`port ${backend}`));

    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was created by the refusals");
    assert.equal(existsSync(path.join(root, "tailscale.log")), false);
  });
});

test("setup stops when port 8444 or 8121 is used by another program, with or without --apply, and changes nothing", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const tailnet = await freePort();
    const base = { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend), AXOFLOW_TAILNET_PORT: String(tailnet) };
    for (const args of [["dev"], ["dev", "--apply"]]) {
      const onTailnet = await holdPort(tailnet, () => runSetup(args, setupEnv(root, base)));
      assert.notEqual(onTailnet.status, 0, args.join(" "));
      assert.match(onTailnet.stderr, new RegExp(`port ${tailnet} is used by something else`));
      const onDb = await holdPort(db, () => runSetup(args, setupEnv(root, base)));
      assert.notEqual(onDb.status, 0, args.join(" "));
      assert.match(onDb.stderr, new RegExp(`port ${db} \\(Postgres`));
    }
    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was created");
    const log = existsSync(path.join(root, "tailscale.log")) ? readFileSync(path.join(root, "tailscale.log"), "utf8") : "";
    assert.doesNotMatch(log, /serve --bg/, "Tailscale is not changed");
  });
});

test("setup stops when Tailscale Serve already sends 8444 elsewhere, even if another entry points at the backend", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const main = httpsEntry(443, { "/": { Proxy: `http://127.0.0.1:${backend}` } });
    const other = httpsEntry(8444, { "/": { Proxy: "http://127.0.0.1:3999" } });
    const status = { TCP: { ...main.TCP, ...other.TCP }, Web: { ...main.Web, ...other.Web } };
    const env = setupEnv(root, {
      AXOFLOW_DB_PORT: String(db),
      AXOFLOW_BACKEND_PORT: String(backend),
      AXOFLOW_TAILSCALE: tailscaleWithStatus(root, status),
    });
    const result = runSetup(["dev", "--apply"], env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /HTTPS port 8444 for something else/);
    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was changed");
  });
});

test("setup stops when Tailscale Serve status cannot be read, and proceeds when 8444 already points at the backend", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const base = { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) };
    const failing = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_TAILSCALE: tailscaleWithStatus(root, {}, { exitCode: 1 }) }));
    assert.notEqual(failing.status, 0);
    assert.match(failing.stderr, /Tailscale Serve status could not be read/);
    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was changed");

    const own = httpsEntry(8444, { "/": { Proxy: `http://127.0.0.1:${backend}` } });
    const rerun = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_TAILSCALE: tailscaleWithStatus(root, own) }));
    assert.equal(rerun.status, 0, rerun.stderr);
  });
});

test("setup stops when Docker is stopped, or the Compose plugin is missing, and changes nothing", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const base = { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) };
    const stopped = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_DOCKER: dockerStub(root, { dockerDown: true }) }));
    assert.notEqual(stopped.status, 0);
    assert.match(stopped.stderr, /Docker is not running/);
    const noCompose = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_DOCKER: dockerStub(root, { composeFails: true }) }));
    assert.notEqual(noCompose.status, 0);
    assert.match(noCompose.stderr, /Docker Compose plugin/);
    const missing = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_DOCKER: path.join(root, "no-docker") }));
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /no-docker is not installed/);
    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was created");
  });
});

test("setup keeps every other crontab entry, and a user with no crontab gets only the AxoFlow line", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const base = { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) };
    const env = setupEnv(root, { ...base, AXOFLOW_CRON_FILE: "", PATH: `${crontabStub(root, "entries")}:${SAFE_PATH}` });
    const result = runSetup(["dev", "--apply"], env);
    assert.equal(result.status, 0, result.stderr);
    const written = readFileSync(path.join(root, "crontab-written.txt"), "utf8");
    assert.match(written, /MAILTO=ops@example\.invalid/);
    assert.match(written, /0 1 \* \* \* \/usr\/bin\/other-job/);
    assert.equal(written.match(/axoflow-backend-dev nightly backup/g).length, 1);

    const fresh = withRootSub(root, "fresh");
    const empty = setupEnv(fresh, { ...base, AXOFLOW_CRON_FILE: "", PATH: `${crontabStub(fresh, "empty")}:${SAFE_PATH}` });
    const none = runSetup(["dev", "--apply"], empty);
    assert.equal(none.status, 0, none.stderr);
    assert.equal(readFileSync(path.join(fresh, "crontab-written.txt"), "utf8").trim().split("\n").length, 1, "only the AxoFlow line");
  });
});

function withRootSub(root, name) {
  const sub = path.join(root, name);
  mkdirSync(sub, { recursive: true });
  return sub;
}

test("setup stops, and writes no crontab, when crontab -l fails for another reason", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const env = setupEnv(root, {
      AXOFLOW_DB_PORT: String(db),
      AXOFLOW_BACKEND_PORT: String(backend),
      AXOFLOW_CRON_FILE: "",
      PATH: `${crontabStub(root, "io")}:${SAFE_PATH}`,
    });
    const result = runSetup(["dev", "--apply"], env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /crontab could not be read/);
    assert.equal(existsSync(path.join(root, "crontab-written.txt")), false, "the crontab is not written");
    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was created");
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
  assert.equal(compose.match(/restart: unless-stopped/g).length, 4);
  assert.equal(compose.match(/no-new-privileges:true/g).length, 4);
  assert.match(backendBlock, /read_only: true/);
  assert.match(backendBlock, /cap_drop:\n\s+- ALL/);
  assert.match(backendBlock, /stop_grace_period: 20s/);
  assert.equal(compose.match(/max-size: "10m"/g).length, 4, "every container limits its log size");
  assert.match(compose, /volumes:\n\s+axoflow-db:\n\s+external: true\n\s+name: \$\{AXOFLOW_DB_VOLUME\}/);
  assert.match(compose, /image: \$\{AXOFLOW_DB_IMAGE\}/);
  assert.doesNotMatch(compose, /forgejo_forgejo/, "no container joins the Forgejo network");
  assert.equal(compose.match(/^ {4}networks:/gm).length, 1, "only the worker names a network");
  assert.doesNotMatch(backendBlock, /^ {4}networks:/m);
  assert.doesNotMatch(compose, /AXOFLOW_TOOLS_TOKEN|POSTGRES_PASSWORD|MINIO_ROOT/);
  assert.match(compose, /"127\.0\.0\.1:\$\{AXOFLOW_MINIO_PORT\}:9000"/);
});

test("the image runs as a non-root user, is pinned by digest, builds locked and carries the revision label", () => {
  const file = read("deploy/backend.Dockerfile");
  assert.match(file, /FROM \$\{RUST_IMAGE\} AS build/);
  assert.match(file, /ARG RUST_IMAGE=\S+@sha256:[0-9a-f]{64}/);
  assert.match(file, /ARG RUNTIME_IMAGE=\S+@sha256:[0-9a-f]{64}/);
  assert.match(file, /cargo build --release --locked -p axoflow-backend/);
  assert.match(file, /^USER axoflow$/m);
  assert.match(file, /org\.opencontainers\.image\.revision="\$\{COMMIT\}"/);
  assert.deepEqual(
    file.match(/^ENV\s.*$/gm),
    ["ENV AXOFLOW_PULL_JOBS=on", 'ENV AXOFLOW_RELEASE="${COMMIT}"'],
    "one ENV turns the pull on, and one names the image's commit",
  );
  assert.match(read("scripts/check-deploy.mjs"), /AXOFLOW_PULL_JOBS=off/, "the container check contacts no job board");
  assert.doesNotMatch(file, /TOKEN|PASSWORD/);
});

test("the image can check the Claude API's certificate, and its build holds the résumé adapter", () => {
  assert.match(read("deploy/backend.Dockerfile"), /apt-get install -y --no-install-recommends ca-certificates curl/);
  const lines = read(".dockerignore").split("\n");
  assert.ok(lines.includes("!packages/resume") && lines.includes("!packages/resume/**"));
  assert.match(read(".env.example"), /^ANTHROPIC_API_KEY=$/m, "the example holds no key");
});

test("the build context admits only what the workspace builds, and takes back secrets inside admitted folders", () => {
  const lines = read(".dockerignore").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  assert.equal(lines[0], "*", "everything is excluded first");
  const lastAdmit = lines.map((line, index) => (line.startsWith("!") ? index : -1)).reduce((a, b) => Math.max(a, b));
  for (const secret of ["**/.env", "**/.env.*", "**/private", "**/private/**", "**/.git", "**/.cephi", "**/node_modules", "**/target"]) {
    const at = lines.indexOf(secret);
    assert.ok(at > lastAdmit, `${secret} comes after every admitting line, so it is the last rule that matches`);
  }
  for (const secret of [".env", "private", ".git", ".cephi", "node_modules", "target"]) {
    assert.ok(!lines.some((line) => line.startsWith("!") && line.slice(1).split("/")[0] === secret), `${secret} is not admitted`);
  }
});

test("the deploy refuses a commit that is not a full SHA and a setup that is not applied, changing nothing", async () => {
  await withRoot((root) => {
    const env = setupEnv(root);
    const badCommit = spawnSync("bash", [path.join(deploy, "backend-deploy.sh"), "dev", "main"], { encoding: "utf8", env });
    assert.equal(badCommit.status, 2);
    const noSetup = spawnSync("bash", [path.join(deploy, "backend-deploy.sh"), "dev", "a".repeat(40)], { encoding: "utf8", env: { ...env, AXOFLOW_DIR: path.join(root, "dev", "backend") }, timeout: LIMIT_MS });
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
    const result = spawnSync("bash", [path.join(deploy, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env, timeout: LIMIT_MS });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /backup failed/);
    assert.deepEqual(readdirSync(backups), ["nightly-20260101T000000Z.dump"]);
    assert.equal(readdirSync(backups).some((name) => name.startsWith(".partial")), false);
  });
});

test("a successful backup is written with mode 600 and keeps the newest 14 nightly and 10 pre-change backups, old .dump files counted", async () => {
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
    const result = spawnSync("bash", [path.join(deploy, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env, timeout: LIMIT_MS });
    assert.equal(result.status, 0, result.stderr);
    const files = readdirSync(backups).sort();
    assert.equal(files.filter((name) => name.startsWith("nightly-")).length, 14);
    assert.equal(files.filter((name) => name.startsWith("pre-change-")).length, 10);
    assert.ok(!files.includes("nightly-20260101T000000Z.dump"), "the oldest nightly file is removed");
    const written = files.find((name) => name.startsWith("nightly-") && !before.has(name)) ?? "";
    assert.ok(written, "the new file has today's stamp");
    assert.equal(statSync(path.join(backups, written)).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(backups, written, "database.dump")).mode & 0o777, 0o600);
    assert.equal(readFileSync(path.join(backups, written, "database.dump"), "utf8"), "DUMP-BYTES\n");
  });
});

test("a lock left by a process that is gone is removed at once, and the backup runs", async () => {
  await withRoot((root) => {
    const installed = path.join(root, "dev", "backend");
    mkdirSync(path.join(installed, "backups"), { recursive: true });
    mkdirSync(path.join(installed, ".lock"));
    writeFileSync(path.join(installed, ".lock", "owner"), "pid=999999\nboot=\n");
    const env = setupEnv(root, { AXOFLOW_DOCKER: dockerStub(root, { containerExists: true }), AXOFLOW_DIR: installed });
    const started = Date.now();
    const result = spawnSync("bash", [path.join(deploy, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env, timeout: LIMIT_MS });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Date.now() - started < 30_000, "the stale lock is not waited for");
    assert.equal(existsSync(path.join(installed, ".lock")), false, "the lock is released");
  });
});

test("the backup and restore read the environment name from the variable, not a literal dev", () => {
  const deployScript = read("deploy/backend-deploy.sh");
  const restore = read("deploy/backend-restore.sh");
  assert.match(deployScript, /AXOFLOW_LOCK_HELD=1 "\$script_dir\/backend-backup\.sh" "\$AXOFLOW_ENVIRONMENT" pre-change/);
  assert.match(restore, /AXOFLOW_LOCK_HELD=1 "\$script_dir\/backend-backup\.sh" "\$AXOFLOW_ENVIRONMENT" pre-change/);
  assert.doesNotMatch(deployScript, /backend-backup\.sh" dev /);
  assert.doesNotMatch(restore, /backend-backup\.sh" dev /);
});

test("the deploy and restore share one answer check in backend-env.sh, sent with the tailnet host name", () => {
  const env = read("deploy/backend-env.sh");
  assert.match(env, /axoflow_wait_for_answer\(\)/);
  assert.match(env, /-H "Host: \$AXOFLOW_TAILNET_URL"/);
  assert.match(read("deploy/backend-restore.sh"), /axoflow_wait_for_answer "\$commit"/);
  assert.match(read("deploy/backend-deploy.sh"), /axoflow_wait_for_answer "\$commit"/);
});

test("the deploy and restore scripts do not use flock or GNU-only options that macOS lacks", () => {
  for (const name of ["backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-setup.sh", "backend-env.sh"]) {
    assert.doesNotMatch(read(`deploy/${name}`), /\bflock\b|readarray|mapfile|declare -A/, name);
  }
});

// ---- a deploy and a restore run against a stub Docker that keeps its state in files -------------------------------

const COMMIT = {
  current: "1".repeat(40),
  next: "2".repeat(40),
  older: "3".repeat(40),
  oldest: "4".repeat(40),
};

// The stub keeps the running commit, the images, the databases and which commits answer in files in `state`.
// `compose up` records the commit in AXOFLOW_BACKEND_IMAGE, and fails for the commits listed in fail-start. Marker files
// change its behavior: db-stopped, db-config-changed (a `compose up db` without --no-recreate replaces the container),
// fail-rename (the target name whose rename fails), signal-at (a word; the script is signalled when a call holds it) and
// compose-error (text Compose prints before it fails).
function deployDockerStub(root) {
  const state = path.join(root, "state");
  mkdirSync(state, { recursive: true });
  const file = path.join(root, "bin", "docker-state");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    `#!/usr/bin/env bash
state="${state}"
echo "$*" >>"${path.join(root, "docker.log")}"
signal() {
  [[ -f "$state/signal-at" ]] && [[ "$1" == *"$(cat "$state/signal-at")"* ]] || return 0
  rm -f "$state/signal-at"
  kill -HUP "$(sed -n 's/^pid=//p' "${path.join(root, "dev", "backend", ".lock", "owner")}")"
}
db_up() { [[ -f "$state/db-container" && ! -f "$state/db-stopped" ]]; }
case "$1" in
  info) exit 0 ;;
  run) exit 0 ;;
  load)
    cat >/dev/null
    # Another deploy's files arrive while this one runs.
    if [[ -f "$state/arrives" ]]; then
      other=$(cat "$state/arrives")
      cp "${path.join(root, "staged", "image.tar.gz")}" "${path.join(root, "dev", "backend", "incoming")}/image-$other.tar.gz"
      cp "${path.join(root, "staged", "scripts.sha256")}" "${path.join(root, "dev", "backend", "incoming")}/scripts-$other.sha256"
    fi
    exit 0
    ;;
  logs) echo "PANIC from the failed version"; exit 0 ;;
  image)
    commit=$(echo "$*" | grep -oE '[0-9a-f]{40}' | head -n 1)
    if [[ "$*" == *Labels* ]]; then
      [[ -n "$commit" ]] && echo "$commit"
      exit 0
    fi
    grep -qx "unit-backend:$commit" "$state/images" 2>/dev/null
    ;;
  images) cat "$state/images" 2>/dev/null; exit 0 ;;
  rmi)
    grep -vx "$2" "$state/images" >"$state/images.tmp" 2>/dev/null || true
    mv "$state/images.tmp" "$state/images"
    echo "$2" >>"$state/removed"
    exit 0
    ;;
  container) [[ -f "$state/db-container" ]] ;;
  volume) [[ -f "$state/volume" ]] ;;
  stop) touch "$state/stopped"; signal "stop"; exit 0 ;;
  start) rm -f "$state/db-stopped"; exit 0 ;;
  inspect)
    if [[ "$*" == *unit-db* ]]; then
      if db_up; then echo true; else echo false; fi
    elif [[ "$*" == *State.Running* ]]; then
      if [[ -f "$state/running" && ! -f "$state/stopped" ]]; then echo true; else echo false; fi
    else
      cat "$state/running" 2>/dev/null
    fi
    exit 0
    ;;
  exec)
    # MinIO's client, emulated with a folder. Markers: store-down, store-full.
    if [[ "$2" == unit-minio || "$3" == unit-minio ]]; then
      [[ -f "$state/store-down" ]] && exit 1
      while [[ $# -gt 0 && "$1" != mc ]]; do shift; done
      shift
      store="$state/store"
      case "$1" in
        ls) exit 0 ;;
        mb) mkdir -p "$store/axoflow/resumes"; exit 0 ;;
        cat) cat "$store/\${2#local/}" 2>/dev/null; exit ;;
        pipe)
          if [[ -f "$state/store-full" ]]; then cat >/dev/null; exit 1; fi
          mkdir -p "$(dirname "$store/\${2#local/}")"; cat >"$store/\${2#local/}"; exit ;;
        find) find "$store/\${2#local/}" -type f -mtime +0 2>/dev/null | sed "s|^$store/|local/|"; exit 0 ;;
        rm) rm "$store/\${2#local/}"; exit ;;
      esac
      exit 0
    fi
    if [[ "$*" == *move-resumes* ]]; then
      if [[ -f "$state/fail-move" ]]; then echo "moved 0 résumés; 1 failed and keep their PDF in the database, rows: 7" >&2; exit 1; fi
      echo "moved 0 résumés"
      exit 0
    fi
    if [[ "$*" == *curl* ]]; then
      # The configuration comes on stdin. The dashboard check asks for a status code: 403 without the login, 401 with it.
      config=$(cat)
      running=$(cat "$state/running" 2>/dev/null || true)
      if [[ ! -f "$state/stopped" ]] && grep -qx "$running" "$state/healthy" 2>/dev/null; then
        if [[ "$*" == *"%{http_code}"* ]]; then
          # A line "<commit> <fault>" in the dashboard file makes that commit's dashboard answer wrongly: "open" lets
          # anyone in, "closed" refuses the login too, "sessionless" shows the jobs to a login with no session, and "absent" is
          # an image from before the dashboard.
          case "$(sed -n "s/^$running //p" "$state/dashboard" 2>/dev/null)" in
            open) echo 200 ;;
            closed) echo 403 ;;
            sessionless) if [[ "$config" == *Tailscale-User-Login* ]]; then echo 200; else echo 403; fi ;;
            absent) exit 7 ;;
            *) if [[ "$config" == *Tailscale-User-Login* ]]; then echo 401; else echo 403; fi ;;
          esac
          exit 0
        fi
        echo '{"result":{"tools":[{"name":"board"},{"name":"step"}]}}'
        exit 0
      fi
      exit 7
    fi
    db_up || { echo "Error response from daemon: container is not running" >&2; exit 1; }
    case "$*" in
      *pg_dump*)
        if [[ -f "$state/dump" ]]; then cat "$state/dump"; else head -c 300000 /dev/zero | tr '\\0' d; fi
        exit 0 ;;
      # The stand-in dump is its own data script, so the files it names are read from the file that is given.
      *"pg_restore --data-only"*) cat; exit 0 ;;
      # The list is read from the head of the file, as pg_restore does, so the rest is never taken from stdin.
      *"pg_restore --list"*) head -c 100 >/dev/null; exit 0 ;;
      *pg_restore*) cat >/dev/null; signal "pg_restore"; exit 0 ;;
    esac
    sql="\${@: -1}"
    name() { echo "$sql" | cut -d'"' -f"$1"; }
    case "$sql" in
      "CREATE DATABASE"*) grep -qx "$(name 2)" "$state/databases" && exit 1; name 2 >>"$state/databases" ;;
      "ALTER DATABASE"*)
        [[ -f "$state/fail-rename" && "$(name 4)" == $(cat "$state/fail-rename") ]] && exit 1
        grep -qx "$(name 2)" "$state/databases" && ! grep -qx "$(name 4)" "$state/databases" || exit 1
        { grep -vx "$(name 2)" "$state/databases"; name 4; } >"$state/databases.tmp"
        mv "$state/databases.tmp" "$state/databases"
        ;;
      "DROP DATABASE"*)
        grep -vx "$(name 2)" "$state/databases" >"$state/databases.tmp"
        mv "$state/databases.tmp" "$state/databases"
        ;;
      "SELECT datname"*) cat "$state/databases" ;;
      "SELECT storage_key"*) cat "$state/live-keys" 2>/dev/null ;;
      # Whether the database has the column for stored files. The marker "columns" holds another answer.
      "SELECT count(*)"*) cat "$state/columns" 2>/dev/null || echo 1 ;;
    esac
    signal "$sql"
    exit 0
    ;;
  compose)
    if [[ -f "$state/compose-error" ]]; then cat "$state/compose-error" >&2; exit 1; fi
    if [[ "\${@: -1}" == check-storage ]]; then [[ ! -f "$state/fail-check-storage" ]]; exit; fi
    if [[ "\${@: -1}" == minio ]]; then exit 0; fi
    if [[ "\${@: -1}" == worker ]]; then [[ ! -f "$state/fail-worker" ]] || exit 1; touch "$state/worker"; exit 0; fi
    if [[ "\${@: -1}" == db ]]; then
      if [[ -f "$state/db-config-changed" && -f "$state/db-container" && "$*" != *--no-recreate* ]]; then
        touch "$state/db-replaced"
      fi
      touch "$state/db-container"
      rm -f "$state/db-stopped"
      exit 0
    fi
    commit=\${AXOFLOW_BACKEND_IMAGE##*:}
    if grep -qx "$commit" "$state/fail-start" 2>/dev/null; then exit 1; fi
    echo "$commit" >"$state/running"
    rm -f "$state/stopped"
    touch "$state/db-container"
    exit 0
    ;;
  *) exit 0 ;;
esac
`,
  );
  writeFileSync(path.join(state, "databases"), "axoflow\npostgres\n");
  chmodSync(file, 0o755);
  return { file, state };
}

function lines(file) {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

// A dev backend folder as setup leaves it, with the deploy scripts installed and the image archive and manifest that CI
// sends. `options` sets the starting state of the stub.
function deployFixture(root, options = {}) {
  const installed = path.join(root, "dev", "backend");
  mkdirSync(path.join(installed, "backups"), { recursive: true });
  mkdirSync(path.join(installed, "incoming"), { recursive: true });
  for (const name of ["backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-env.sh", "backend.compose.yml"]) {
    copyFileSync(path.join(deploy, name), path.join(installed, name));
    chmodSync(path.join(installed, name), 0o755);
  }
  const token = "t".repeat(48);
  writeFileSync(path.join(installed, "db.env"), "POSTGRES_PASSWORD=pppppppppppppppp\n");
  writeFileSync(path.join(installed, "backend.env"), `AXOFLOW_TOOLS_TOKEN=${token}\nDATABASE_URL=postgres://u:p@127.0.0.1:5432/axoflow\nAXOFLOW_DASHBOARD_LOGIN=${LOGIN}\n`);
  chmodSync(path.join(installed, "db.env"), 0o600);
  chmodSync(path.join(installed, "backend.env"), 0o600);
  writeFileSync(path.join(installed, "minio.env"), "MINIO_ROOT_USER=unit\nMINIO_ROOT_PASSWORD=ssssssssssssssss\n", { mode: 0o600 });
  writeFileSync(path.join(installed, "setup-done"), "done\n");
  const staged = path.join(root, "staged");
  mkdirSync(staged, { recursive: true });
  writeFileSync(path.join(staged, "image.tar.gz"), gzipSync(Buffer.from("image archive stand-in\n")));
  const manifest = ["backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-env.sh", "backend.compose.yml"]
    .map((name) => `${createHash("sha256").update(readFileSync(path.join(installed, name))).digest("hex")}  ${name}\n`)
    .join("");
  writeFileSync(path.join(staged, "scripts.sha256"), manifest);
  if (options.current) writeFileSync(path.join(installed, "current-commit"), `${options.current}\n`);
  if (options.previous) writeFileSync(path.join(installed, "previous-commit"), `${options.previous}\n`);

  const { file, state } = deployDockerStub(root);
  writeFileSync(path.join(state, "images"), (options.images ?? []).map((commit) => `unit-backend:${commit}\n`).join(""));
  if (options.running) writeFileSync(path.join(state, "running"), `${options.running}\n`);
  if (options.healthy) writeFileSync(path.join(state, "healthy"), options.healthy.map((commit) => `${commit}\n`).join(""));
  if (options.failStart) writeFileSync(path.join(state, "fail-start"), options.failStart.map((commit) => `${commit}\n`).join(""));
  if (options.database) {
    writeFileSync(path.join(state, "db-container"), "");
    writeFileSync(path.join(state, "volume"), "");
  } else if (options.volumeOnly) {
    writeFileSync(path.join(state, "volume"), "");
  }
  return {
    installed,
    staged,
    state,
    env: {
      PATH: SAFE_PATH,
      HOME: root,
      AXOFLOW_ROOT: root,
      AXOFLOW_DIR: installed,
      AXOFLOW_DOCKER: file,
      AXOFLOW_IMAGE_REPO: "unit-backend",
      AXOFLOW_PROJECT: "unit-project",
      AXOFLOW_DB_CONTAINER: "unit-db",
      AXOFLOW_BACKEND_CONTAINER: "unit-backend-c",
      AXOFLOW_DB_VOLUME: "unit-volume",
      AXOFLOW_MINIO_CONTAINER: "unit-minio",
      AXOFLOW_MINIO_VOLUME: "unit-minio-volume",
      AXOFLOW_PROBE_SECONDS: "4",
    },
  };
}

const incoming = (fixture, commit) => [
  path.join(fixture.installed, "incoming", `image-${commit}.tar.gz`),
  path.join(fixture.installed, "incoming", `scripts-${commit}.sha256`),
];

// Puts the image archive and the manifest where CI puts them for one commit.
function send(fixture, commit) {
  const [image, manifest] = incoming(fixture, commit);
  copyFileSync(path.join(fixture.staged, "image.tar.gz"), image);
  copyFileSync(path.join(fixture.staged, "scripts.sha256"), manifest);
}

function deploy_(fixture, commit) {
  send(fixture, commit);
  return spawnSync("bash", [path.join(fixture.installed, "backend-deploy.sh"), "dev", commit], { encoding: "utf8", env: fixture.env, timeout: LIMIT_MS });
}

test("a new version that cannot be started is replaced by the previous one, which is checked, and the output names the backup and the restore", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, {
      current: COMMIT.current,
      images: [COMMIT.current, COMMIT.next],
      running: COMMIT.current,
      healthy: [COMMIT.current],
      failStart: [COMMIT.next],
      database: true,
    });
    const result = deploy_(fixture, COMMIT.next);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, new RegExp(`the previous version \\(${COMMIT.current}\\) is running again and answers`));
    assert.equal(readFileSync(path.join(fixture.state, "running"), "utf8").trim(), COMMIT.current, "the old version runs");
    assert.match(result.stderr, /the database was NOT restored/);
    const backup = readdirSync(path.join(fixture.installed, "backups")).find((name) => name.startsWith("pre-change-"));
    assert.ok(backup, "the pre-change backup was written");
    assert.match(result.stderr, new RegExp(`backend-restore\\.sh dev .*${backup}`), "the restore command names the backup of this run");
    assert.equal(readFileSync(path.join(fixture.installed, "current-commit"), "utf8").trim(), COMMIT.current);
  });
});

// AC15: the deploy judges the new version by its dashboard too, and an older image only by board and step.
for (const [fault, meaning, codes] of [
  ["open", "answers 200 without the login", "200 without the login and 200 with it"],
  ["closed", "answers 403 with the login", "403 without the login and 403 with it"],
  ["sessionless", "answers a login with no session", "403 without the login and 200 with it"],
  ["absent", "has no dashboard", "000 without the login and 000 with it"],
]) {
  test(`a new version whose dashboard ${meaning} fails the deploy, and an older one with no dashboard is restored`, async () => {
    await withRoot((root) => {
      const fixture = deployFixture(root, running({ healthy: [COMMIT.current, COMMIT.next] }));
      writeFileSync(path.join(fixture.state, "dashboard"), `${COMMIT.current} absent\n${COMMIT.next} ${fault}\n`);
      const result = deploy_(fixture, COMMIT.next);
      assert.notEqual(result.status, 0, "the deploy fails");
      assert.match(
        result.stdout,
        new RegExp(`the new version answers board and step, but its dashboard check failed: /api/jobs answered HTTP ${codes} \\(expected 403 and 401\\); starting the previous version again`),
      );
      assert.match(result.stdout, new RegExp(`the previous version \\(${COMMIT.current}\\) is running again and answers`));
      assert.equal(readFileSync(path.join(fixture.state, "running"), "utf8").trim(), COMMIT.current);
    });
  });
}

test("a restore of a version with no dashboard succeeds on board and step alone", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    writeFileSync(path.join(fixture.state, "dashboard"), `${COMMIT.current} absent\n`);
    const result = restoreRun(fixture, writeBackup(fixture, stamped("nightly", 1)));
    assert.equal(result.status, 0, result.stderr);
  });
});

test("a new version that does not answer is replaced by the previous one, and the failure is not reported as success", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, {
      current: COMMIT.current,
      images: [COMMIT.current, COMMIT.next],
      running: COMMIT.current,
      healthy: [COMMIT.current],
      database: true,
    });
    const result = deploy_(fixture, COMMIT.next);
    assert.notEqual(result.status, 0, "the deploy fails");
    assert.match(result.stdout, /the new version did not answer; starting the previous version again/);
    assert.equal(readFileSync(path.join(fixture.state, "running"), "utf8").trim(), COMMIT.current);
  });
});

test("a redeploy of the running commit keeps the image before it, and removes the older ones", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, {
      current: COMMIT.current,
      previous: COMMIT.next,
      images: [COMMIT.current, COMMIT.next, COMMIT.older],
      running: COMMIT.current,
      healthy: [COMMIT.current],
      database: true,
    });
    const result = deploy_(fixture, COMMIT.current);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(path.join(fixture.installed, "previous-commit"), "utf8").trim(), COMMIT.next, "the version before stays the rollback target");
    assert.deepEqual(lines(path.join(fixture.state, "images")).sort(), [`unit-backend:${COMMIT.current}`, `unit-backend:${COMMIT.next}`].sort());
    assert.deepEqual(lines(path.join(fixture.state, "removed")), [`unit-backend:${COMMIT.older}`]);
  });
});

test("a new commit keeps the current image and the one before it, and removes the rest", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, {
      current: COMMIT.current,
      previous: COMMIT.older,
      images: [COMMIT.current, COMMIT.older, COMMIT.oldest, COMMIT.next],
      running: COMMIT.current,
      healthy: [COMMIT.next],
      database: true,
    });
    const result = deploy_(fixture, COMMIT.next);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(path.join(fixture.installed, "previous-commit"), "utf8").trim(), COMMIT.current);
    assert.deepEqual(lines(path.join(fixture.state, "images")).sort(), [`unit-backend:${COMMIT.current}`, `unit-backend:${COMMIT.next}`].sort());
    assert.deepEqual(lines(path.join(fixture.state, "removed")).sort(), [`unit-backend:${COMMIT.older}`, `unit-backend:${COMMIT.oldest}`].sort());
  });
});

test("a volume whose database container is gone is started and backed up before the new version starts", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, {
      current: COMMIT.current,
      images: [COMMIT.current, COMMIT.next],
      running: COMMIT.current,
      healthy: [COMMIT.next],
      volumeOnly: true,
    });
    const result = deploy_(fixture, COMMIT.next);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(lines(path.join(root, "docker.log")).some((line) => line.endsWith("up -d --no-recreate db")), "the database is started for its backup");
    assert.ok(readdirSync(path.join(fixture.installed, "backups")).some((name) => name.startsWith("pre-change-")), "a backup of the data was written");
  });
});

test("a first deploy whose start fails names no backup, since none was made in this run", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, { images: [COMMIT.next], failStart: [COMMIT.next] });
    writeFileSync(path.join(fixture.installed, "backups", "pre-change-20250101T000000Z.dump"), "old");
    const result = deploy_(fixture, COMMIT.next);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no pre-change backup was made in this run/);
    assert.doesNotMatch(result.stderr, /20250101T000000Z/, "an older backup is not named");
    assert.match(result.stdout, /there is no previous version to start/);
  });
});

test("a lock left by a process that is gone does not stop a deploy", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, { current: COMMIT.current, images: [COMMIT.current, COMMIT.next], running: COMMIT.current, healthy: [COMMIT.next], database: true });
    mkdirSync(path.join(fixture.installed, ".lock"));
    writeFileSync(path.join(fixture.installed, ".lock", "owner"), "pid=999999\nboot=\n");
    const started = Date.now();
    const result = deploy_(fixture, COMMIT.next);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Date.now() - started < 30_000);
    assert.equal(existsSync(path.join(fixture.installed, ".lock")), false);
  });
});

test("a deploy that fails before it reads the archive still removes the incoming files", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, { images: [COMMIT.next], failStart: [COMMIT.next] });
    writeFileSync(path.join(fixture.installed, "backend.env"), "AXOFLOW_TOOLS_TOKEN=short\n");
    writeFileSync(path.join(fixture.installed, "backend-backup.sh"), "#!/usr/bin/env bash\nexit 0\n");
    const drift = deploy_(fixture, COMMIT.next);
    assert.notEqual(drift.status, 0);
    assert.match(drift.stderr, /backend-setup\.sh dev --apply/);
    assert.deepEqual(readdirSync(path.join(fixture.installed, "incoming")), [], "the archive and the manifest are removed");
  });
});

test("the restore reports success only when the backend answers on the restored database", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, { current: COMMIT.current, images: [COMMIT.current], running: COMMIT.current, healthy: [COMMIT.current], database: true });
    const backup = path.join(fixture.installed, "backups", "nightly-20250101T000000Z.dump");
    writeFileSync(backup, "dump");
    const good = spawnSync("bash", [path.join(fixture.installed, "backend-restore.sh"), "dev", backup], { encoding: "utf8", env: fixture.env, timeout: LIMIT_MS });
    assert.equal(good.status, 0, good.stderr);

    writeFileSync(path.join(fixture.state, "healthy"), "");
    const silent = spawnSync("bash", [path.join(fixture.installed, "backend-restore.sh"), "dev", backup], { encoding: "utf8", env: fixture.env, timeout: LIMIT_MS });
    assert.notEqual(silent.status, 0, "a backend that does not answer is not a restore");
    assert.match(silent.stderr, /does not answer on it/);
  });
});

// ---- data and settings that must not be lost ------------------------------------------------------------------------

const restoreRun = (fixture, file, options = {}) =>
  spawnSync("bash", [path.join(fixture.installed, "backend-restore.sh"), "dev", file], {
    encoding: "utf8",
    env: fixture.env,
    timeout: LIMIT_MS,
    ...options,
  });

const running = (options = {}) => ({
  current: COMMIT.current,
  images: [COMMIT.current, COMMIT.next],
  running: COMMIT.current,
  healthy: [COMMIT.current],
  database: true,
  ...options,
});

const stamped = (prefix, day) => `${prefix}-202501${String(day).padStart(2, "0")}T000000Z.dump`;

function writeBackup(fixture, name, content = "dump") {
  const file = path.join(fixture.installed, "backups", name);
  writeFileSync(file, content);
  return file;
}

const mark = (fixture, name, content = "") => writeFileSync(path.join(fixture.state, name), content);
const databases = (fixture) => lines(path.join(fixture.state, "databases"));
const backendIsUp = (fixture) => existsSync(path.join(fixture.state, "running")) && !existsSync(path.join(fixture.state, "stopped"));
const recorded = (fixture) => readFileSync(path.join(fixture.installed, "current-commit"), "utf8").trim();

test("restoring the oldest of 10 pre-change backups keeps that file, and removes no other backup", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    for (let day = 1; day <= 10; day += 1) writeBackup(fixture, stamped("pre-change", day));
    for (let day = 1; day <= 15; day += 1) writeBackup(fixture, stamped("nightly", day));
    const backups = path.join(fixture.installed, "backups");
    const before = readdirSync(backups);
    const result = restoreRun(fixture, path.join(backups, stamped("pre-change", 1)));
    assert.equal(result.status, 0, result.stderr);
    for (const name of before) assert.ok(existsSync(path.join(backups, name)), `${name} is still there`);
  });
});

test("a backup never overwrites one made in the same second, and prunes only the files it made itself", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    const backups = path.join(fixture.installed, "backups");
    const taken = [];
    for (let ahead = 0; ahead < 4; ahead += 1) {
      const stamp = new Date(Date.now() + ahead * 1000).toISOString().replace(/[-:]|\.\d{3}/g, "");
      taken.push(writeBackup(fixture, `nightly-${stamp}.dump`, "earlier"));
    }
    for (let day = 1; day <= 10; day += 1) writeBackup(fixture, stamped("pre-change", day));
    writeBackup(fixture, "pre-change-before-upgrade.dump", "kept by hand");
    const result = spawnSync("bash", [path.join(fixture.installed, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env: fixture.env, timeout: LIMIT_MS });
    assert.equal(result.status, 0, result.stderr);
    for (const file of taken) assert.equal(readFileSync(file, "utf8"), "earlier", path.basename(file));
    assert.ok(existsSync(path.join(backups, stamped("pre-change", 1))), "a file named by hand takes no place among the ten");
    assert.ok(existsSync(path.join(backups, "pre-change-before-upgrade.dump")));
  });
});

test("a dump larger than a pipe holds is backed up and restored, though pg_restore --list reads only its head", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    const backup = spawnSync("bash", [path.join(fixture.installed, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env: fixture.env, timeout: LIMIT_MS });
    assert.equal(backup.status, 0, backup.stderr);
    const result = restoreRun(fixture, writeBackup(fixture, stamped("nightly", 1), "d".repeat(2_000_000)));
    assert.equal(result.status, 0, result.stderr);
  });
});

test("a deploy leaves a running or stopped database container as it is until the backup is made", async () => {
  for (const stopped of [false, true]) {
    await withRoot((root) => {
      const fixture = deployFixture(root, running({ healthy: [COMMIT.next] }));
      mark(fixture, "db-config-changed");
      if (stopped) mark(fixture, "db-stopped");
      const result = deploy_(fixture, COMMIT.next);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(existsSync(path.join(fixture.state, "db-replaced")), false, "the container was not replaced before the backup");
      const calls = lines(path.join(root, "docker.log"));
      const dump = calls.findIndex((line) => line.includes("pg_dump"));
      assert.ok(calls.slice(0, dump).every((line) => !line.startsWith("compose") || line.includes("--no-recreate")));
    });
  }
});

test("a failed repeat deploy records the version that it started again", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running({ previous: COMMIT.next, healthy: [COMMIT.next] }));
    const result = deploy_(fixture, COMMIT.current);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, new RegExp(`previous version \\(${COMMIT.next}\\) is running again`));
    assert.equal(recorded(fixture), COMMIT.next);
  });
});

test("a deploy whose output is no longer read still goes back to the previous version", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    const result = spawnSync(
      "bash",
      // The reader goes away as the new version starts, as a dropped SSH session would.
      ["-c", 'exec 3> >(grep -q "starting the new version"); "$0" dev "$1" >&3 2>&3', path.join(fixture.installed, "backend-deploy.sh"), COMMIT.next],
      { encoding: "utf8", env: fixture.env, timeout: LIMIT_MS },
    );
    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(path.join(fixture.state, "running"), "utf8").trim(), COMMIT.current, "the old version runs");
    assert.equal(existsSync(path.join(fixture.installed, ".lock")), false, "the lock is released");
  });
});

test("Compose's messages, which can quote the settings files, never reach the output of a deploy or a restore", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    mark(fixture, "compose-error", "unterminated quoted value 'SECRETVALUE123\n");
    const deployed = deploy_(fixture, COMMIT.next);
    assert.notEqual(deployed.status, 0);
    assert.doesNotMatch(deployed.stdout + deployed.stderr, /SECRETVALUE123/);
    assert.match(deployed.stderr, /docker compose failed/);
    const restored = restoreRun(fixture, writeBackup(fixture, stamped("nightly", 1)));
    assert.notEqual(restored.status, 0);
    assert.doesNotMatch(restored.stdout + restored.stderr, /SECRETVALUE123/);
  });
});

test("a restore with the database container stopped says so, and does not call the file bad", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    mark(fixture, "db-stopped");
    const result = restoreRun(fixture, writeBackup(fixture, stamped("nightly", 1)));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /database container unit-db is not running/);
    assert.match(result.stderr, /docker start unit-db/);
    assert.doesNotMatch(result.stderr, /does not read back/);
  });
});

for (const at of ["stop", "CREATE DATABASE", "pg_restore", "RENAME TO \"axoflow_replaced_", "RENAME TO \"axoflow\""]) {
  test(`a restore signalled during "${at}" leaves the database in place and the backend running, and records it`, async () => {
    await withRoot((root) => {
      const fixture = deployFixture(root, running());
      const file = writeBackup(fixture, stamped("nightly", 1));
      mark(fixture, "signal-at", at);
      const result = restoreRun(fixture, file);
      assert.equal(existsSync(path.join(fixture.state, "signal-at")), false, "the signal was sent");
      assert.match(result.stdout, /the backend was started again/, "the person is told, not only the log");
      assert.ok(databases(fixture).includes("axoflow"), databases(fixture).join(","));
      assert.ok(!databases(fixture).some((name) => name.startsWith("axoflow_restore_")), "no half-restored database is left");
      assert.ok(backendIsUp(fixture), "the backend runs");
      assert.equal(existsSync(path.join(fixture.installed, ".lock")), false);
      assert.match(readFileSync(path.join(fixture.installed, "backups", "restore.log"), "utf8"), /restore dev/);
    });
  });
}

test("a restore whose second rename fails puts the first one back", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    mark(fixture, "fail-rename", "axoflow");
    const result = restoreRun(fixture, writeBackup(fixture, stamped("nightly", 1)));
    assert.notEqual(result.status, 0);
    // The stub refuses every rename to the live name, so the data stays under the kept name and the output must say so.
    const kept = databases(fixture).find((name) => name.startsWith("axoflow_replaced_"));
    assert.ok(kept, "the current data is kept");
    assert.match(result.stderr, new RegExp(`ALTER DATABASE "${kept}" RENAME TO "axoflow"`), "the way back is printed");
    assert.doesNotMatch(result.stderr, /current data is unchanged/);
    assert.ok(databases(fixture).some((name) => name.startsWith("axoflow_restore_")), "nothing is dropped while the live name is missing");
  });
});

test("after the swap, a failure names the kept database and the ways back, with commands that work", async () => {
  for (const failure of ["no answer", "no start"]) {
    await withRoot((root) => {
      const fixture = deployFixture(root, running(failure === "no answer" ? { healthy: [] } : { failStart: [COMMIT.current] }));
      const result = restoreRun(fixture, writeBackup(fixture, stamped("nightly", 1)));
      assert.notEqual(result.status, 0, failure);
      const kept = databases(fixture).find((name) => name.startsWith("axoflow_replaced_"));
      assert.match(result.stderr, new RegExp(kept), failure);
      assert.match(result.stderr, /backend-restore\.sh dev .*pre-change-\d{8}T\d{6}Z(?!\.dump)/, "the safety backup is the way back");
      assert.doesNotMatch(result.stderr, /backend-deploy\.sh/, failure);
      if (failure === "no start") assert.match(result.stderr, /axoflow_compose "axoflow-backend:\$\(cat current-commit\)"|axoflow_compose "unit-backend:\$\(cat current-commit\)"/);
    });
  }
});

// ---- the lock ---------------------------------------------------------------------------------------------------------

function lockFixture(root, owner) {
  const fixture = deployFixture(root, running());
  const lock = path.join(fixture.installed, ".lock");
  mkdirSync(lock);
  if (owner !== null) writeFileSync(path.join(lock, "owner"), owner);
  fixture.env.AXOFLOW_LOCK_WAIT_SECONDS = "2";
  fixture.backup = () =>
    spawnSync("bash", [path.join(fixture.installed, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env: fixture.env, timeout: 20_000 });
  return { fixture, lock };
}

test("a lock held by another user's live process is not taken over, and the wait is said out loud", async () => {
  await withRoot((root) => {
    const { fixture, lock } = lockFixture(root, "pid=1\nboot=\n");
    const result = fixture.backup();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /waiting for the lock held by process 1\b/);
    assert.equal(readFileSync(path.join(lock, "owner"), "utf8"), "pid=1\nboot=\n");
  });
});

test("a lock whose owner was never written is removed once it is old, and not before", async () => {
  await withRoot((root) => {
    const { fixture, lock } = lockFixture(root, null);
    assert.notEqual(fixture.backup().status, 0, "a young lock may still be writing its owner");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(lock, old, old);
    const result = fixture.backup();
    assert.equal(result.status, 0, result.stderr);
  });
});

test("a waiter that judged a lock stale does not take away the lock another waiter has just taken", async () => {
  await withRoot((root) => {
    const { fixture, lock } = lockFixture(root, "pid=999999\nboot=\n");
    // Between this waiter's first judgement and its removal, another one removes the dead lock and takes a new one.
    const script = `source "$0"; axoflow_backend_load dev || exit 9
eval "judge() $(declare -f axoflow_lock_is_stale | tail -n +2)"
axoflow_lock_is_stale() {
  local verdict=0
  judge "$1" || verdict=$?
  if (( verdict == 0 )) && [[ ! -f "$AXOFLOW_DIR/swapped" ]]; then
    touch "$AXOFLOW_DIR/swapped"
    rm -rf "$1"; mkdir "$1"; printf 'pid=%s\\nboot=\\n' "$PPID" >"$1/owner"
  fi
  return $verdict
}
axoflow_lock`;
    const result = spawnSync("bash", ["-c", script, path.join(fixture.installed, "backend-env.sh")], { encoding: "utf8", env: fixture.env, timeout: 20_000 });
    assert.equal(result.status, 1, `the second waiter must not get the lock: ${result.stderr}`);
    assert.match(readFileSync(path.join(lock, "owner"), "utf8"), new RegExp(`pid=${process.pid}\\b`));
  });
});

test("a backup failure in the cron log carries its time", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    mark(fixture, "db-stopped");
    const result = spawnSync("bash", [path.join(fixture.installed, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env: fixture.env, timeout: LIMIT_MS });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ backup failed/m);
  });
});

// ---- setup -------------------------------------------------------------------------------------------------------------

async function freeSetup(root, extra = {}) {
  const { db, backend } = await ports();
  const tailnet = await freePort();
  return {
    db,
    backend,
    tailnet,
    env: setupEnv(root, { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend), AXOFLOW_TAILNET_PORT: String(tailnet), ...extra }),
  };
}

function refused(root, result, message) {
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, message);
  assert.equal(existsSync(path.join(root, "dev")), false, "nothing was changed");
}

test("setup stops when Tailscale already forwards TCP on the port, funnels it, or serves more than the backend on it", async () => {
  await withRoot(async (root) => {
    const { env, backend, tailnet } = await freeSetup(root);
    const target = { Proxy: `http://127.0.0.1:${backend}` };
    const own = httpsEntry(tailnet, { "/": target });
    const cases = [
      { TCP: { [tailnet]: { TCPForward: "127.0.0.1:22" } } },
      { Foreground: { session: { TCP: { [tailnet]: { TCPForward: "127.0.0.1:22" } } } } },
      { ...own, AllowFunnel: { [`cephilab.tail6bc98a.ts.net:${tailnet}`]: true } },
      httpsEntry(tailnet, { "/": { Proxy: "http://127.0.0.1:3999" }, "/x": target }),
      httpsEntry(tailnet, { "/": target, "/x": { Proxy: "http://127.0.0.1:3999" } }),
    ];
    for (const config of cases) {
      const result = runSetup(["dev", "--apply"], { ...env, AXOFLOW_TAILSCALE: tailscaleWithStatus(root, config) });
      refused(root, result, new RegExp(`port ${tailnet}`));
    }
  });
});

// Some machines have no IPv6 at all (a cloud build VM, for one). Only that error skips the test below.
const noIpv6 = await new Promise((resolve) => {
  const probe = net.createServer();
  probe.once("error", (error) => resolve(["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(error.code)));
  probe.listen({ port: 0, host: "::1" }, () => probe.close(() => resolve(false)));
});

test("setup stops when a program listens on the tailnet port on an address other than 127.0.0.1", { skip: noIpv6 && "this machine has no IPv6" }, async () => {
  await withRoot(async (root) => {
    const { env, tailnet } = await freeSetup(root);
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen({ port: tailnet, host: "::1", ipv6Only: true }, resolve));
    try {
      refused(root, runSetup(["dev", "--apply"], env), new RegExp(`port ${tailnet} is used`));
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });
});

test("setup checks a port when its own container exists but is not running", async () => {
  await withRoot(async (root) => {
    for (const containerStatus of ["exited", "restarting"]) {
      const { env, backend, db } = await freeSetup(root);
      const docker = dockerStub(root, { containerExists: true, containerStatus });
      for (const port of [backend, db]) {
        const result = await holdPort(port, () => runSetup(["dev", "--apply"], { ...env, AXOFLOW_DOCKER: docker }));
        refused(root, result, new RegExp(`port ${port}`));
      }
    }
  });
});

test("setup says it is incomplete, what was done and that --apply is safe to repeat, when Tailscale refuses the change", async () => {
  await withRoot(async (root) => {
    const { env } = await freeSetup(root);
    const result = runSetup(["dev", "--apply"], { ...env, AXOFLOW_TAILSCALE: tailscaleWithStatus(root, {}, { refuseServe: true }) });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /setup is NOT complete/);
    assert.match(result.stderr, /secrets.*scripts.*volume.*cron/);
    assert.match(result.stderr, /--apply.*again/);
    assert.equal(existsSync(path.join(root, "dev", "backend", "setup-done")), false);
  });
});

test("setup writes back only what crontab -l printed on its output, blank lines included", async () => {
  await withRoot(async (root) => {
    const { env } = await freeSetup(root, { AXOFLOW_CRON_FILE: "" });
    env.PATH = `${crontabStub(root, "warns")}:${SAFE_PATH}`;
    const result = runSetup(["dev", "--apply"], env);
    assert.equal(result.status, 0, result.stderr);
    const written = readFileSync(path.join(root, "crontab-written.txt"), "utf8");
    assert.doesNotMatch(written, /warning/);
    assert.match(written, /other-job/);
  });
});

// ---- the documents and the build-context check ---------------------------------------------------------------------------

test("the document names the backup log, and its second-device check carries no token", () => {
  const doc = read("docs/deploy.md");
  assert.match(doc, /backups\/backup\.log/);
  const row = doc.split("\n").find((line) => line.startsWith("| Another device is refused"));
  assert.doesNotMatch(row, /first command|TOKEN|Authorization|--config/);
  assert.match(row, /curl /);
});

test("the trial build context holds no ignored file, follows no link, and plants every folder that must stay out", async () => {
  // Importing the check must not run it, so the guard is checked in the source before the import.
  assert.match(read("scripts/check-deploy.mjs"), /^if \(invokedDirectly\)/m, "the check runs only when it is the program");
  const { makeTrialContext } = await import("../check-deploy.mjs");
  await withRoot((root) => {
    const source = path.join(root, "source");
    const outside = path.join(root, "real-env");
    mkdirSync(path.join(source, "packages", "db", "private"), { recursive: true });
    mkdirSync(path.join(source, "private"));
    writeFileSync(outside, "REAL\n");
    symlinkSync(outside, path.join(source, ".env"));
    symlinkSync(outside, path.join(source, "linked"));
    writeFileSync(path.join(source, ".gitignore"), ".env\nprivate/\n");
    writeFileSync(path.join(source, "private", "resume.txt"), "REAL RESUME\n");
    writeFileSync(path.join(source, "packages", "db", "private", "resume.txt"), "REAL RESUME\n");
    writeFileSync(path.join(source, "Cargo.toml"), "[workspace]\n");
    assert.equal(spawnSync("git", ["init", "-q", source]).status, 0);
    const context = path.join(root, "context");
    const planted = makeTrialContext(source, context);
    assert.equal(readFileSync(outside, "utf8"), "REAL\n", "the link's target is untouched");
    assert.equal(existsSync(path.join(context, "linked")), false, "no link is copied");
    assert.equal(existsSync(path.join(context, "private", "resume.txt")), false);
    assert.ok(existsSync(path.join(context, "Cargo.toml")));
    for (const folder of [".git", "node_modules", "target"]) {
      assert.ok(planted.some((file) => file.split("/").includes(folder) && existsSync(path.join(context, file))), folder);
    }
  });
});

// ---- what the last review found -------------------------------------------------------------------------------------

test("the token is in no argument of any command a deploy or a restore runs", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running({ healthy: [COMMIT.current, COMMIT.next] }));
    assert.equal(deploy_(fixture, COMMIT.next).status, 0);
    assert.equal(restoreRun(fixture, writeBackup(fixture, stamped("nightly", 1))).status, 0);
    const calls = readFileSync(path.join(root, "docker.log"), "utf8");
    assert.match(calls, /curl .*--config -/, "the answer check ran, so its arguments are in the log");
    assert.doesNotMatch(calls, /t{48}|Authorization/, "the token goes through stdin only");
  });
});

test("a deploy removes its own incoming files only, so a deploy that waits behind it still has them", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running({ healthy: [COMMIT.next] }));
    mark(fixture, "arrives", COMMIT.older);
    const result = deploy_(fixture, COMMIT.next);
    assert.equal(result.status, 0, result.stderr);
    for (const file of incoming(fixture, COMMIT.older)) assert.ok(existsSync(file), file);
    for (const file of incoming(fixture, COMMIT.next)) assert.equal(existsSync(file), false, file);
  });
});

test("a failed deploy keeps the failed version's logs on the server, out of CI's output, and records what happened", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    const result = deploy_(fixture, COMMIT.next);
    assert.notEqual(result.status, 0);
    const kept = path.join(fixture.installed, "backups", `failed-${COMMIT.next}.log`);
    assert.match(readFileSync(kept, "utf8"), /PANIC from the failed version/);
    assert.equal(statSync(kept).mode & 0o777, 0o600);
    assert.ok(result.stderr.includes(kept), "the output names the file");
    assert.doesNotMatch(result.stdout + result.stderr, /PANIC/);
    const log = readFileSync(path.join(fixture.installed, "backups", "deploy.log"), "utf8");
    assert.match(log, /did not answer/);
    assert.match(log, /backend-restore\.sh dev .*pre-change-\d{8}T\d{6}Z(?!\.dump)/, "the backup to restore is recorded");
    assert.match(log, /did not become healthy/);
  });
});

test("a successful deploy is recorded on the server", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running({ healthy: [COMMIT.next] }));
    assert.equal(deploy_(fixture, COMMIT.next).status, 0);
    assert.match(readFileSync(path.join(fixture.installed, "backups", "deploy.log"), "utf8"), /running and checked/);
  });
});

test("a restore with no database container gives the command that creates one", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running({ database: false }));
    const result = restoreRun(fixture, writeBackup(fixture, stamped("nightly", 1)));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /axoflow_compose "unit-backend:\$\(cat current-commit\)" up -d/);
  });
});

test("setup asks for the dashboard login on standard input, refuses an invalid one before any change, and adds one line", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const dashboard = await freePort();
    const base = { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend), AXOFLOW_DASHBOARD_PORT: String(dashboard) };

    for (const input of ["\n", "dev\n", "a@b@c\n", "dev\"@example.com\n", "dev=x@example.com\n"]) {
      const refused = runSetup(["dev", "--apply"], setupEnv(root, base), input);
      assert.notEqual(refused.status, 0, `${JSON.stringify(input)} must be refused`);
      assert.match(refused.stderr, /dashboard login is not valid/);
      if (input.trim().length > 4) {
        assert.ok(!`${refused.stdout}${refused.stderr}`.includes(input.trim()), "the rejected value is not echoed");
      }
    }
    assert.equal(existsSync(path.join(root, "dev")), false, "a refused login changes nothing");
    assert.ok(!existsSync(path.join(root, "tailscale.log")) || !readFileSync(path.join(root, "tailscale.log"), "utf8").includes("serve --bg"), "Tailscale is not changed");

    const first = runSetup(["dev", "--apply"], setupEnv(root, base), `${LOGIN}\n`);
    assert.equal(first.status, 0, first.stderr);
    const installed = path.join(root, "dev", "backend");
    const original = readFileSync(path.join(installed, "backend.env"), "utf8");
    const withoutLogin = original.replace(/^AXOFLOW_DASHBOARD_LOGIN=.*\n/m, "").replace(/\n?$/, "");
    writeFileSync(path.join(installed, "backend.env"), withoutLogin, { mode: 0o600 });

    const added = runSetup(["dev", "--apply"], setupEnv(root, base), "name@github\n");
    assert.equal(added.status, 0, added.stderr);
    assert.match(added.stderr + added.stdout, /added the dashboard login/);
    const after = readFileSync(path.join(installed, "backend.env"), "utf8");
    assert.equal(after.match(/^AXOFLOW_DASHBOARD_LOGIN=/gm).length, 1, "one login line");
    assert.match(after, /^AXOFLOW_DASHBOARD_LOGIN=name@github$/m);
    assert.ok(after.startsWith(withoutLogin), "every existing line is kept, the token included");
    assert.equal(statSync(path.join(installed, "backend.env")).mode & 0o777, 0o600, "still mode 600");
    const logs = ["tailscale.log", "docker.log", "crontab-written.txt"].map((name) => (existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), "utf8") : ""));
    for (const [label, output] of [["stdout", added.stdout], ["stderr", added.stderr], ...["tailscale", "docker", "crontab"].map((name, index) => [name, logs[index]])]) {
      assert.ok(!output.includes("name@github"), `the login is in no output and no command log (${label})`);
    }

    const again = runSetup(["dev", "--apply"], setupEnv(root, base), "");
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stdout + again.stderr, /Enter the one/, "a login that is set is not asked for again");
    assert.equal(readFileSync(path.join(installed, "backend.env"), "utf8"), after);
  });
});

test("setup stops, changing nothing, when HTTPS 8446 is used by something else or the dashboard port is taken", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const dashboard = await freePort();
    const base = { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend), AXOFLOW_DASHBOARD_PORT: String(dashboard) };

    const taken = await holdPort(dashboard, () => runSetup(["dev", "--apply"], setupEnv(root, base)));
    assert.notEqual(taken.status, 0);
    assert.match(taken.stderr, new RegExp(`port ${dashboard} \\(the dashboard`));

    const other = tailscaleWithStatus(root, httpsEntry(8446, { "/": { Proxy: "http://127.0.0.1:9999" } }), { name: "tailscale-other" });
    const elsewhere = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_TAILSCALE: other }));
    assert.notEqual(elsewhere.status, 0);
    assert.match(elsewhere.stderr, /HTTPS port 8446 for something else/);

    const blocked = await holdPort(8446, () => runSetup(["dev", "--apply"], setupEnv(root, base)));
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /port 8446 is used by something else/);
    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was created by the refusals");
  });
});

test("the dashboard check sends the login only through standard input, and only a deploy of the new commit runs it", () => {
  const env = read("deploy/backend-env.sh");
  const check = env.slice(env.indexOf("axoflow_dashboard_answers()"), env.indexOf("axoflow_wait_for_answer()"));
  assert.match(check, /--config -/, "curl reads its settings from standard input");
  assert.match(check, /Tailscale-User-Login: %s/, "the login is a header in the settings, not an argument");
  assert.doesNotMatch(check, /-H|--header/, "no header is given as an argument");
  assert.match(check, /\[\[ "\$code_without" == 403 && "\$code_with" == 401 \]\]/);
  assert.match(read("deploy/backend-deploy.sh"), /axoflow_wait_for_answer "\$commit" dashboard/);
  assert.doesNotMatch(read("deploy/backend-deploy.sh"), /axoflow_wait_for_answer "\$back" dashboard/, "a rollback is judged by board and step");
  assert.doesNotMatch(read("deploy/backend-restore.sh"), /dashboard/, "a restore is judged by board and step");
});

test("the image builds the dashboard with a digest-pinned Node image and serves it from /app/dashboard", () => {
  const file = read("deploy/backend.Dockerfile");
  assert.match(file, /ARG NODE_IMAGE=\S+@sha256:[0-9a-f]{64}/);
  assert.match(file, /FROM \$\{NODE_IMAGE\} AS web/);
  assert.match(file, /npm ci --ignore-scripts --workspace=@axoflow\/dashboard/);
  assert.match(file, /COPY --from=web \/src\/apps\/dashboard\/dist \/app\/dashboard/);
  const compose = read("deploy/backend.compose.yml");
  assert.match(compose, /AXOFLOW_DASHBOARD_FILES: "\/app\/dashboard"/);
  assert.match(compose, /AXOFLOW_DASHBOARD_ADDR: "127\.0\.0\.1:\$\{AXOFLOW_DASHBOARD_PORT\}"/);
  assert.match(compose, /AXOFLOW_DASHBOARD_HOSTS: "\$\{AXOFLOW_DASHBOARD_TAILNET_URL\}"/);
});

// A program in its own process, because runSetup blocks this one. It answers every request with 403 and the body given.
async function withForbiddingServer(port, body, fn) {
  const code = `require("node:http").createServer((_, res) => { res.writeHead(403); res.end(process.argv[2]); }).listen(Number(process.argv[1]), "127.0.0.1", () => console.log("up"));`;
  const child = spawn(process.execPath, ["-e", code, String(port), body], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.once("data", resolve);
      child.once("exit", () => reject(new Error("the stand-in server did not start")));
    });
    return await fn();
  } finally {
    child.kill();
  }
}

const REFUSAL = '{"code":"forbidden","message":"This address may not use the dashboard."}';

test("setup takes the dashboard port for its own only when the dashboard's refusal answers there", async () => {
  const rust = read("apps/backend/src/access.rs").match(/FORBIDDEN_BODY: &str =\s*"((?:\\.|[^"\\])*)";/);
  assert.ok(rust, "the refusal is found in access.rs");
  assert.equal(JSON.parse(`"${rust[1]}"`), REFUSAL);
  assert.ok(read("deploy/backend-setup.sh").includes(`dashboard_refusal='${REFUSAL}'`), "setup compares the same body");

  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const dashboard = await freePort();
    const env = setupEnv(root, { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend), AXOFLOW_DASHBOARD_PORT: String(dashboard) });
    const other = await withForbiddingServer(dashboard, "Forbidden", () => runSetup(["dev", "--apply"], env));
    assert.notEqual(other.status, 0, "another program that answers 403 is not the dashboard");
    assert.match(other.stderr, new RegExp(`port ${dashboard} \\(the dashboard`));
    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was changed");

    const ours = await withForbiddingServer(dashboard, REFUSAL, () => runSetup(["dev", "--apply"], env));
    assert.equal(ours.status, 0, ours.stderr);
  });
});

test("setup replaces a blank or malformed login line, and keeps every other line", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const env = setupEnv(root, { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) });
    assert.equal(runSetup(["dev", "--apply"], env).status, 0);
    const file = path.join(root, "dev", "backend", "backend.env");
    const others = readFileSync(file, "utf8").replace(/^AXOFLOW_DASHBOARD_LOGIN=.*\n/m, "");
    for (const bad of ["AXOFLOW_DASHBOARD_LOGIN=", "AXOFLOW_DASHBOARD_LOGIN=  ", "AXOFLOW_DASHBOARD_LOGIN=dev", 'AXOFLOW_DASHBOARD_LOGIN="a@example.com"', "AXOFLOW_DASHBOARD_LOGIN=a@example.com\nAXOFLOW_DASHBOARD_LOGIN="]) {
      const broken = `${bad}\n${others}`;
      writeFileSync(file, broken);
      const plan = runSetup(["dev"], env, "");
      assert.match(plan.stdout, /replace that line/, JSON.stringify(bad));
      const refused = runSetup(["dev", "--apply"], env, "\n");
      assert.notEqual(refused.status, 0, JSON.stringify(bad));
      assert.equal(readFileSync(file, "utf8"), broken, "a refused login changes nothing");

      const fixed = runSetup(["dev", "--apply"], env, "name@github\n");
      assert.equal(fixed.status, 0, fixed.stderr);
      assert.match(fixed.stdout, /replaced the dashboard login/);
      assert.equal(readFileSync(file, "utf8"), `${others}AXOFLOW_DASHBOARD_LOGIN=name@github\n`);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }
  });
});

test("the next steps of setup do not leave the dashboard to the ZBook alone", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const result = runSetup(["dev", "--apply"], setupEnv(root, { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) }));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /only the devices you open the dashboard from reach TCP 8446/);
    assert.doesNotMatch(result.stdout, /only\s+the ZBook reach\S*[^,.]*8446/);
    assert.match(result.stdout, /gateway error/);
  });
});

// ---- the file store: backup sets, restore, deploy order and setup ------------------------------------------------------

const sha = (content) => createHash("sha256").update(content).digest("hex");
// A stored file as the backend names it: a random part and the SHA-256 of its bytes.
const stored = (content, id = "a") => ({ content, key: `resumes/${id.repeat(32)}-${sha(content)}`, name: `${id.repeat(32)}-${sha(content)}` });
const ONE = stored("%PDF-one", "a");
const TWO = stored("%PDF-two", "b");
// The part of a dump that names files, which the stub gives back to the script that reads it.
const dumpNaming = (...files) =>
  `COPY public.resumes (id, account_id, storage_key) FROM stdin;\n${files.map((file, index) => `${index + 1}\t1\t${file.key}\n`).join("")}9\t1\t\\N\n\\.\n`;

const storePath = (fixture, file) => path.join(fixture.state, "store", "axoflow", file.key);
function put(fixture, file, content = file.content) {
  mkdirSync(path.dirname(storePath(fixture, file)), { recursive: true });
  writeFileSync(storePath(fixture, file), content);
}

// A running backend whose database names two files that are in the store.
function withStore(root, options = {}) {
  const fixture = deployFixture(root, running(options));
  writeFileSync(path.join(fixture.state, "dump"), dumpNaming(ONE, TWO));
  put(fixture, ONE);
  put(fixture, TWO);
  writeFileSync(path.join(fixture.state, "live-keys"), `${ONE.key}\n${TWO.key}\n`);
  return fixture;
}

const backupsOf = (fixture) => path.join(fixture.installed, "backups");
const sets = (fixture, prefix) => readdirSync(backupsOf(fixture)).filter((name) => name.startsWith(prefix)).sort();
const backupRun = (fixture, kind) =>
  spawnSync("bash", [path.join(fixture.installed, "backend-backup.sh"), "dev", kind], { encoding: "utf8", env: fixture.env, timeout: LIMIT_MS });

// A set as the backup writes it, for a restore to read.
function writeSet(fixture, name, files) {
  const set = path.join(backupsOf(fixture), name);
  mkdirSync(path.join(set, "files"), { recursive: true });
  writeFileSync(path.join(set, "database.dump"), dumpNaming(...files));
  for (const file of files) writeFileSync(path.join(set, "files", file.name), file.content);
  writeFileSync(path.join(set, "files.sha256"), files.map((file) => `${sha(file.content)}  files/${file.name}\n`).join(""));
  return set;
}

test("a backup set holds the dump, every file the dump names and their sums, readable by its owner alone", async () => {
  await withRoot((root) => {
    const fixture = withStore(root);
    const result = backupRun(fixture, "nightly");
    assert.equal(result.status, 0, result.stderr);
    const [name] = sets(fixture, "nightly-");
    const set = path.join(backupsOf(fixture), name);
    assert.match(name, /^nightly-\d{8}T\d{6}Z$/);
    assert.match(result.stdout, new RegExp(`backup written: ${set}`));
    assert.deepEqual(readdirSync(set).sort(), ["database.dump", "files", "files.sha256"]);
    for (const file of [ONE, TWO]) assert.equal(readFileSync(path.join(set, "files", file.name), "utf8"), file.content);
    assert.equal(readFileSync(path.join(set, "files.sha256"), "utf8"), [ONE, TWO].map((file) => `${sha(file.content)}  files/${file.name}\n`).join(""));
    for (const folder of [set, path.join(set, "files")]) assert.equal(statSync(folder).mode & 0o777, 0o700);
    for (const file of ["database.dump", "files.sha256", `files/${ONE.name}`]) assert.equal(statSync(path.join(set, file)).mode & 0o777, 0o600);
  });
});

for (const [fault, damage] of [
  ["a damaged file", (fixture) => put(fixture, TWO, "other bytes")],
  ["a missing file", (fixture) => rmSync(storePath(fixture, TWO))],
  ["a store that is down", (fixture) => mark(fixture, "store-down")],
]) {
  test(`with ${fault} the set is kept as incomplete, the exit is not zero and nothing is removed`, async () => {
    await withRoot((root) => {
      const fixture = withStore(root);
      for (let day = 1; day <= 16; day += 1) writeBackup(fixture, stamped("nightly", day));
      put(fixture, stored("unnamed", "c"));
      damage(fixture);
      const result = backupRun(fixture, "nightly");
      assert.equal(result.status, 3, result.stderr);
      assert.match(result.stderr, /backup incomplete: [12] of 2 résumé files/);
      const [name] = sets(fixture, "incomplete-nightly-");
      const set = path.join(backupsOf(fixture), name);
      assert.equal(readFileSync(path.join(set, "database.dump"), "utf8"), dumpNaming(ONE, TWO));
      assert.equal(sets(fixture, "nightly-").length, 16, "no older backup is removed");
      assert.ok(existsSync(storePath(fixture, stored("unnamed", "c"))), "no stored file is removed");
    });
  });
}

test("pruning keeps 14 nightly backups, sets and .dump files counted together, and removes whole sets", async () => {
  await withRoot((root) => {
    const fixture = withStore(root);
    for (let day = 1; day <= 8; day += 1) writeSet(fixture, `nightly-202501${String(day).padStart(2, "0")}T000000Z`, [ONE]);
    for (let day = 9; day <= 15; day += 1) writeBackup(fixture, stamped("nightly", day));
    assert.equal(backupRun(fixture, "nightly").status, 0);
    const left = sets(fixture, "nightly-");
    assert.equal(left.length, 14);
    assert.ok(!left.includes("nightly-20250101T000000Z") && !left.includes("nightly-20250102T000000Z"));
    assert.ok(left.includes("nightly-20250103T000000Z"));
  });
});

test("only a nightly backup removes stored files that no row names, and only once they are over a day old", async () => {
  await withRoot((root) => {
    const fixture = withStore(root);
    const oldUnnamed = stored("old", "c");
    const newUnnamed = stored("new", "d");
    put(fixture, oldUnnamed);
    put(fixture, newUnnamed);
    const old = new Date(Date.now() - 3 * 86_400_000);
    for (const file of [ONE, oldUnnamed]) utimesSync(storePath(fixture, file), old, old);
    assert.equal(backupRun(fixture, "pre-change").status, 0);
    assert.ok(existsSync(storePath(fixture, oldUnnamed)), "a deploy's backup removes no file");
    assert.equal(backupRun(fixture, "nightly").status, 0);
    assert.equal(existsSync(storePath(fixture, oldUnnamed)), false);
    for (const file of [ONE, TWO, newUnnamed]) assert.ok(existsSync(storePath(fixture, file)), file.key);
  });
});

test("a restore of a set puts back missing and damaged files before it swaps the database, and deletes none", async () => {
  await withRoot((root) => {
    const fixture = withStore(root);
    const set = writeSet(fixture, "nightly-20250101T000000Z", [ONE, TWO]);
    rmSync(storePath(fixture, ONE));
    put(fixture, TWO, "damaged");
    const other = stored("other", "c");
    put(fixture, other);
    const result = restoreRun(fixture, set);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /2 résumé files were put back/);
    assert.match(result.stdout, /the safety backup is incomplete/, "a damaged store does not stop the repair");
    for (const file of [ONE, TWO, other]) assert.equal(readFileSync(storePath(fixture, file), "utf8"), file.content);
    const calls = lines(path.join(root, "docker.log"));
    assert.ok(calls.findLastIndex((line) => line.includes(" pipe ")) < calls.findIndex((line) => /^stop /.test(line)), "files first");
    assert.ok(calls.every((line) => !/ mc rm /.test(line)));
  });
});

for (const [fault, spoil, message] of [
  ["a file of the set does not have its sum", (fixture, set) => writeFileSync(path.join(set, "files", ONE.name), "bad"), /does not have its SHA-256/],
  ["the set does not list a file its dump names", (fixture, set) => writeFileSync(path.join(set, "files.sha256"), `${sha(ONE.content)}  files/${ONE.name}\n`), /does not hold every file/],
  ["a file cannot be put back", (fixture) => { rmSync(storePath(fixture, ONE)); mark(fixture, "store-full"); }, /could not be put back/],
]) {
  test(`a restore stops and leaves the current database when ${fault}`, async () => {
    await withRoot((root) => {
      const fixture = withStore(root);
      const set = writeSet(fixture, "nightly-20250101T000000Z", [ONE, TWO]);
      spoil(fixture, set);
      const result = restoreRun(fixture, set);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
      assert.deepEqual(databases(fixture), ["axoflow", "postgres"]);
      assert.ok(backendIsUp(fixture));
      assert.ok(lines(path.join(root, "docker.log")).every((line) => !/^stop /.test(line)), "the backend is not stopped");
    });
  });
}

test("a restore of a .dump file from before the file store moves its PDFs, and says the command when that fails", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    const old = writeBackup(fixture, stamped("nightly", 1));
    const result = restoreRun(fixture, old);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /moved 0 résumés/);
    mark(fixture, "fail-move");
    const failed = restoreRun(fixture, old);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /docker exec unit-backend-c axoflow-backend move-resumes/);
  });
});

test("a restore on the version from before the file store succeeds and runs no move", async () => {
  await withRoot((root) => {
    const fixture = deployFixture(root, running());
    // The previous image: its database has no column for stored files, and it has no move command.
    mark(fixture, "columns", "0\n");
    mark(fixture, "fail-move");
    const result = restoreRun(fixture, writeBackup(fixture, stamped("pre-change", 1)));
    assert.equal(result.status, 0, result.stderr);
    assert.ok(lines(path.join(root, "docker.log")).every((line) => !line.includes("move-resumes")));
  });
});

test("an incomplete set restores with the files it has, and says how many are missing", async () => {
  await withRoot((root) => {
    const fixture = withStore(root);
    // TWO was already lost when the set was made, so neither the set nor the store has it.
    const set = writeSet(fixture, "incomplete-nightly-20250101T000000Z", [ONE, TWO]);
    rmSync(path.join(set, "files", TWO.name));
    writeFileSync(path.join(set, "files.sha256"), `${sha(ONE.content)}  files/${ONE.name}\n`);
    rmSync(storePath(fixture, ONE));
    rmSync(storePath(fixture, TWO));
    const result = restoreRun(fixture, set);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /1 résumé files that the database names are not in this incomplete set or the store/);
    assert.equal(readFileSync(storePath(fixture, ONE), "utf8"), ONE.content);
    assert.ok(databases(fixture).some((name) => name.startsWith("axoflow_replaced_")), "the database was swapped");
  });
});

test("a set takes the file names from its dump, not from the rows as they are while it is made", async () => {
  await withRoot((root) => {
    const fixture = withStore(root);
    // TWO was replaced by another upload after the dump was made: the rows now name a third file.
    const newer = stored("newer", "c");
    put(fixture, newer);
    writeFileSync(path.join(fixture.state, "live-keys"), `${ONE.key}\n${newer.key}\n`);
    const result = backupRun(fixture, "pre-change");
    assert.equal(result.status, 0, result.stderr);
    const [name] = sets(fixture, "pre-change-");
    assert.deepEqual(readdirSync(path.join(backupsOf(fixture), name, "files")).sort(), [ONE.name, TWO.name]);
  });
});

test("a deploy backs up, checks the store with the new image, starts the version and only then moves the files", async () => {
  await withRoot((root) => {
    const fixture = withStore(root, { healthy: [COMMIT.next] });
    const result = deploy_(fixture, COMMIT.next);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /moved 0 résumés/);
    const calls = lines(path.join(root, "docker.log"));
    const at = (pattern) => calls.findIndex((line) => pattern.test(line));
    const order = [/pg_dump/, /up -d minio$/, /run --rm --no-deps -T backend check-storage$/, /up -d --remove-orphans$/, /axoflow-backend move-resumes$/].map(at);
    assert.ok(order.every((index) => index >= 0), String(order));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
  });
});

for (const [fault, marker] of [["the backup is incomplete", "store-down"], ["the store check fails", "fail-check-storage"]]) {
  test(`a deploy stops with the running version untouched when ${fault}`, async () => {
    await withRoot((root) => {
      const fixture = withStore(root, { healthy: [COMMIT.next] });
      mark(fixture, marker);
      const result = deploy_(fixture, COMMIT.next);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /the running version is untouched/);
      assert.equal(readFileSync(path.join(fixture.state, "running"), "utf8").trim(), COMMIT.current);
      assert.ok(lines(path.join(root, "docker.log")).every((line) => !/up -d --remove-orphans$|move-resumes/.test(line)));
    });
  });
}

test("a deploy whose move fails keeps the new version running, exits non-zero and says how to run it again", async () => {
  await withRoot((root) => {
    const fixture = withStore(root, { healthy: [COMMIT.next] });
    mark(fixture, "fail-move");
    const result = deploy_(fixture, COMMIT.next);
    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(path.join(fixture.state, "running"), "utf8").trim(), COMMIT.next);
    assert.equal(recorded(fixture), COMMIT.next);
    assert.match(result.stderr, /docker exec unit-backend-c axoflow-backend move-resumes/);
    assert.match(result.stderr, /rows: 7/);
  });
});

test("setup lists the store, makes its secrets, volume and storage lines once, and prints no secret", async () => {
  await withRoot(async (root) => {
    const { env } = await freeSetup(root);
    const plan = runSetup(["dev"], env);
    assert.equal(plan.status, 0, plan.stderr);
    for (const said of [/minio\.env/, /pull the file store image: cgr\.dev\/chainguard\/minio@sha256:/, new RegExp(`127\\.0\\.0\\.1:${STORE_PORT}`), /create the external volume unit-minio-volume/]) {
      assert.match(plan.stdout, said);
    }
    assert.equal(existsSync(path.join(root, "dev")), false);

    const first = runSetup(["dev", "--apply"], env);
    assert.equal(first.status, 0, first.stderr);
    const installed = path.join(root, "dev", "backend");
    const secrets = readFileSync(path.join(installed, "minio.env"), "utf8");
    assert.equal(statSync(path.join(installed, "minio.env")).mode & 0o777, 0o600);
    const [, key] = /^MINIO_ROOT_USER=([A-Za-z0-9]{20})$/m.exec(secrets);
    const [, secret] = /^MINIO_ROOT_PASSWORD=([A-Za-z0-9]{48})$/m.exec(secrets);
    const backendEnv = readFileSync(path.join(installed, "backend.env"), "utf8");
    for (const line of [`AXOFLOW_STORAGE_ENDPOINT=http://127.0.0.1:${STORE_PORT}`, "AXOFLOW_STORAGE_BUCKET=axoflow", `AXOFLOW_STORAGE_ACCESS_KEY=${key}`, `AXOFLOW_STORAGE_SECRET_KEY=${secret}`]) {
      assert.ok(backendEnv.split("\n").includes(line), line.split("=")[0]);
    }
    const log = readFileSync(path.join(root, "docker.log"), "utf8");
    assert.match(log, /^pull cgr\.dev\/chainguard\/minio@sha256:/m);
    for (const value of [key, secret]) assert.ok(!`${first.stdout}${first.stderr}${log}`.includes(value), "no secret is printed or passed");

    const again = runSetup(["dev", "--apply"], { ...env, AXOFLOW_DOCKER: dockerStub(root, { volumeExists: true, imageExists: true }) }, "");
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readFileSync(path.join(installed, "minio.env"), "utf8"), secrets);
    assert.equal(readFileSync(path.join(installed, "backend.env"), "utf8"), backendEnv);

    rmSync(path.join(installed, "minio.env"));
    const orphan = runSetup(["dev", "--apply"], { ...env, AXOFLOW_DOCKER: dockerStub(root, { volumeExists: true }) }, "");
    assert.notEqual(orphan.status, 0);
    assert.match(orphan.stderr, /file store's volume unit-minio-volume exists but/);
    assert.equal(readFileSync(path.join(installed, "backend.env"), "utf8"), backendEnv, "nothing was changed");
  });
});

test("setup stops before any change when something else holds the file store's port", async () => {
  await withRoot(async (root) => {
    const { env } = await freeSetup(root);
    const result = await holdPort(STORE_PORT, () => runSetup(["dev", "--apply"], env));
    refused(root, result, new RegExp(`port ${STORE_PORT} \\(the file store`));
  });
});

test("the worker is in a profile of its own, non-root, read-only, limited, on loopback, with no other secret", () => {
  const compose = read("deploy/backend.compose.yml");
  const worker = compose.split(/^  worker:/m)[1].split(/^  backend:/m)[0];
  assert.match(worker, /profiles: \["worker"\]/);
  assert.match(worker, /env_file:\n\s+- path: worker\.env\n/);
  assert.doesNotMatch(worker, /backend\.env|db\.env|minio\.env/);
  assert.match(worker, /"127\.0\.0\.1:\$\{AXOFLOW_WORKER_PORT\}:8161"/);
  assert.match(worker, /read_only: true/);
  assert.match(worker, /cap_drop:\n\s+- ALL/);
  assert.doesNotMatch(worker, /cap_add|privileged|network_mode/);
  assert.match(worker, /cpus: \$\{AXOFLOW_WORKER_CPUS\}\n\s+mem_limit: 8g/);
  assert.match(read("deploy/backend-env.sh"), /AXOFLOW_WORKER_CPUS:-6\}/);
  const image = read("deploy/worker.Dockerfile");
  assert.match(image, /^USER axoflow$/m);
  assert.match(image, /@sha256:[0-9a-f]{64}/);
  const { version } = { version: JSON.parse(read("apps/worker/package.json")).dependencies["playwright-core"] };
  assert.ok(image.includes(`playwright-core@${version} install --with-deps chromium`));
});

// The rules worker-firewall.sh makes, from stand-in iptables commands that only record them.
function firewallRules(root, action) {
  const bin = path.join(root, `firewall-${action}`);
  mkdirSync(bin, { recursive: true });
  const log = path.join(bin, "rules.log");
  for (const name of ["iptables", "ip6tables"]) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\necho "${name} $*" >>"${log}"\n[[ "$*" != *" -C "* ]]\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  const result = spawnSync("bash", [path.join(deploy, "worker-firewall.sh"), action], { encoding: "utf8", env: { PATH: `${bin}:${SAFE_PATH}` } });
  assert.equal(result.status, 0, result.stderr);
  return readFileSync(log, "utf8").trim().split("\n").map((line) => line.replace(/ -w -t mangle/, ""));
}

const addressNumber = (address) => address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);

// What the recorded IPv4 rules do with a packet that arrives on the worker's bridge. `own` are the server's addresses.
function verdict(rules, destination, { established = false, own = [] } = {}) {
  const added = rules.filter((rule) => rule.startsWith("iptables "));
  const jump = added.find((rule) => rule.startsWith("iptables -I PREROUTING 1 -i axoworker0 -j "));
  if (jump === undefined) return "pass";
  const chain = jump.split(" ").at(-1);
  for (const rule of added.filter((line) => line.startsWith(`iptables -A ${chain} `))) {
    const [matcher, target] = rule.slice(`iptables -A ${chain} `.length).split(" -j ");
    let matches;
    if (matcher === "-m conntrack --ctstate ESTABLISHED,RELATED") matches = established;
    else if (matcher === "-m addrtype --dst-type LOCAL") matches = own.includes(destination);
    else {
      const [net, bits] = /^-d (\S+)$/.exec(matcher)[1].split("/");
      const size = 2 ** (32 - Number(bits));
      matches = Math.floor(addressNumber(destination) / size) === Math.floor(addressNumber(net) / size);
    }
    if (matches) return target === "DROP" ? "drop" : "pass";
  }
  return "pass";
}

test("the firewall drops the private, link-local and tailnet ranges and the server itself", async () => {
  await withRoot((root) => {
    const rules = firewallRules(root, "apply");
    const own = ["198.51.100.1", "203.0.113.9"];
    for (const address of ["10.0.0.1", "10.255.255.254", "172.16.0.1", "172.31.255.254", "192.168.0.1", "169.254.169.254", "100.64.0.1", "100.127.255.254", ...own]) {
      assert.equal(verdict(rules, address, { own }), "drop", address);
    }
    for (const address of ["1.1.1.1", "172.32.0.1", "100.128.0.1", "192.169.0.1"]) {
      assert.equal(verdict(rules, address, { own }), "pass", address);
    }
    assert.equal(verdict(rules, "10.0.0.1", { established: true }), "pass", "a reply to the server's own connection");
    assert.ok(rules.includes("ip6tables -I PREROUTING 1 -i axoworker0 -j DROP"));
    assert.ok(firewallRules(root, "remove").includes("iptables -D PREROUTING -i axoworker0 -j AXOFLOW-WORKER"));
  });
});

test("setup says when it has no tailnet address for the worker, and a later run adds it and keeps the token", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const env = setupEnv(root, { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) });
    const workerEnv = () => readFileSync(path.join(root, "dev", "backend", "worker.env"), "utf8");
    const first = runSetup(["dev", "--apply"], env);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /the worker will not fill.*tailscale ip -4/);
    assert.match(workerEnv(), /^AXOFLOW_WORKER_TAILNET_ADDRESS=$/m);
    const token = workerEnv().match(/^AXOFLOW_WORKER_TOKEN=.+$/m)[0];
    const addressed = stub(
      root,
      "tailscale-addressed",
      `if [[ "$*" == "ip -4" ]]; then echo 100.101.102.103; exit 0; fi
if [[ "$*" == "serve status --json" ]]; then echo '{}'; fi
exit 0`,
      "tailscale",
    );
    const second = runSetup(["dev", "--apply"], { ...env, AXOFLOW_TAILSCALE: addressed, AXOFLOW_DOCKER: dockerStub(root, { volumeExists: true }) }, "");
    assert.equal(second.status, 0, second.stderr);
    assert.doesNotMatch(second.stdout, /the worker will not fill/);
    assert.equal(workerEnv(), `${token}\nAXOFLOW_WORKER_TAILNET_ADDRESS=100.101.102.103\n`);
    assert.equal(statSync(path.join(root, "dev", "backend", "worker.env")).mode & 0o777, 0o600);
  });
});

test("setup makes one worker token for both sides, prints it nowhere and says how to install the firewall", async () => {
  await withRoot(async (root) => {
    const { db, backend } = await ports();
    const env = setupEnv(root, { AXOFLOW_DB_PORT: String(db), AXOFLOW_BACKEND_PORT: String(backend) });
    const first = runSetup(["dev", "--apply"], env);
    assert.equal(first.status, 0, first.stderr);
    const installed = path.join(root, "dev", "backend");
    assert.equal(statSync(path.join(installed, "worker.env")).mode & 0o777, 0o600);
    const workerEnv = readFileSync(path.join(installed, "worker.env"), "utf8");
    const token = workerEnv.match(/^AXOFLOW_WORKER_TOKEN=([A-Za-z0-9]{48})$/m)[1];
    const backendEnv = readFileSync(path.join(installed, "backend.env"), "utf8");
    assert.ok(backendEnv.includes(`AXOFLOW_WORKER_TOKEN=${token}\n`));
    assert.ok(backendEnv.includes(`AXOFLOW_WORKER_URL=http://127.0.0.1:${WORKER_PORT}\n`));
    assert.doesNotMatch(workerEnv, /DATABASE|ANTHROPIC|TOOLS|STORAGE|PASSWORD/);
    assert.ok(!`${first.stdout}${first.stderr}`.includes(token), "the token is not printed");
    assert.match(first.stdout, /sudo bash .*worker-firewall\.sh install/);
    const second = runSetup(["dev", "--apply"], { ...env, AXOFLOW_DOCKER: dockerStub(root, { volumeExists: true }) }, "");
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(path.join(installed, "worker.env"), "utf8"), workerEnv);
    assert.equal(readFileSync(path.join(installed, "backend.env"), "utf8"), backendEnv);
  });
});

test("a worker that cannot start does not fail or roll back the backend", async () => {
  await withRoot((root) => {
    const commit = "c".repeat(40);
    const fixture = deployFixture(root, { images: [commit], healthy: [commit] });
    mark(fixture, "fail-worker");
    writeFileSync(path.join(fixture.installed, "worker.env"), "AXOFLOW_WORKER_TOKEN=unit\n", { mode: 0o600 });
    const result = deploy_(fixture, commit);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /the worker could not be started/);
    assert.equal(recorded(fixture), commit);
    assert.ok(backendIsUp(fixture));
  });
});
