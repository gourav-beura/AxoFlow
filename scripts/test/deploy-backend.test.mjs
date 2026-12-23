// The fast tests of the dev backend's deploy scripts, part of `npm run check`. They run the scripts against a temporary
// folder, with stubs for Docker, Tailscale and crontab that record their calls, so nothing on this machine is changed.
// The one exception is the Compose file, which `docker compose config` renders without starting anything. The slow
// container checks are in scripts/check-deploy.mjs (`npm run check:deploy`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { IMAGE as POSTGRES_IMAGE } from "../with-test-db.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const deploy = path.join(repo, "deploy");
const read = (file) => readFileSync(path.join(repo, file), "utf8");
// A test that waits on a lock must fail in a minute, not in the ten minutes the lock allows.
const LIMIT_MS = 60_000;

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
function dockerStub(root, { volumeExists = false, dumpFails = false, containerExists = false, composeFails = false, dockerDown = false } = {}) {
  stubCount += 1;
  return stub(
    root,
    `docker-${stubCount}`,
    `case "$*" in
  info*) exit ${dockerDown ? 1 : 0} ;;
  "compose version"*) exit ${composeFails ? 1 : 0} ;;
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

// A Tailscale stub whose `serve status` prints the given text and exits with the given code.
function tailscaleWithStatus(root, text, exitCode = 0) {
  writeFileSync(path.join(root, "serve-status.txt"), text);
  return stub(
    root,
    "tailscale-status",
    `if [[ "$*" == "serve status" ]]; then cat "${path.join(root, "serve-status.txt")}"; exit ${exitCode}; fi\nexit 0`,
    "tailscale",
  );
}

// A crontab stub: `mode` is how `crontab -l` answers, and `crontab -` writes its input to a file in the root.
function crontabStub(root, mode) {
  const listing = {
    empty: `echo "no crontab for $(id -un)" >&2; exit 1`,
    io: `echo "crontab: I/O error" >&2; exit 1`,
    entries: `printf 'MAILTO=ops@example.invalid\\n0 1 * * * /usr/bin/other-job\\n'`,
  }[mode];
  const file = path.join(root, "cronbin", "crontab");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    `#!/usr/bin/env bash\nif [[ "$1" == "-l" ]]; then ${listing}; fi\ncat >"${path.join(root, "crontab-written.txt")}"\n`,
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
  return spawnSync("bash", [path.join(deploy, "backend-setup.sh"), ...args], { encoding: "utf8", env, timeout: LIMIT_MS });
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
  assert.match(env, /AXOFLOW_TAILNET_HOST:-cephilab\.tail6bc98a\.ts\.net/);
  assert.ok(env.includes(POSTGRES_IMAGE), "the database image is the one scripts/with-test-db.mjs uses");
});

test("the Compose file, rendered for dev, resolves to loopback ports, host networking and the external volume", () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "axoflow compose test "));
  try {
    copyFileSync(path.join(deploy, "backend.compose.yml"), path.join(folder, "backend.compose.yml"));
    writeFileSync(path.join(folder, "db.env"), "");
    writeFileSync(path.join(folder, "backend.env"), "");
    const rendered = spawnSync(
      "docker",
      ["compose", "-p", "axoflow-backend-dev", "-f", "backend.compose.yml", "config", "--format", "json"],
      {
        cwd: folder,
        encoding: "utf8",
        timeout: LIMIT_MS,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          AXOFLOW_DB_IMAGE: POSTGRES_IMAGE,
          AXOFLOW_BACKEND_IMAGE: "axoflow-backend:0000000000000000000000000000000000000000",
          AXOFLOW_DB_CONTAINER: "axoflow-db-dev",
          AXOFLOW_BACKEND_CONTAINER: "axoflow-backend-dev",
          AXOFLOW_DB_VOLUME: "axoflow-db-dev",
          AXOFLOW_DB_PORT: "8121",
          AXOFLOW_BACKEND_PORT: "8111",
          AXOFLOW_BACKEND_NETWORK_MODE: "host",
        },
      },
    );
    assert.equal(rendered.status, 0, rendered.stderr);
    const config = JSON.parse(rendered.stdout);
    const [db, backend] = [config.services.db, config.services.backend];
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
    assert.match(first.stdout, /https:\/\/cephilab\.tail6bc98a\.ts\.net:8444\/mcp/, "the next steps give the address");
    assert.match(first.stdout, /240 seconds/, "the next steps give the timeout");
    assert.match(first.stdout, /docs\/deploy\.md/, "the next steps point at the server checks");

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
    const status = [
      "https://cephilab.tail6bc98a.ts.net (tailnet only)",
      `|-- / proxy http://127.0.0.1:${backend}`,
      "",
      "https://cephilab.tail6bc98a.ts.net:8444 (tailnet only)",
      "|-- / proxy http://127.0.0.1:3999",
      "",
    ].join("\n");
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
    const failing = runSetup(["dev", "--apply"], setupEnv(root, { ...base, AXOFLOW_TAILSCALE: tailscaleWithStatus(root, "", 1) }));
    assert.notEqual(failing.status, 0);
    assert.match(failing.stderr, /Tailscale Serve status could not be read/);
    assert.equal(existsSync(path.join(root, "dev")), false, "nothing was changed");

    const own = [
      "https://cephilab.tail6bc98a.ts.net:8444 (tailnet only)",
      `|-- / proxy http://127.0.0.1:${backend}`,
      "",
    ].join("\n");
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
    const env = setupEnv(root, { ...base, AXOFLOW_CRON_FILE: "", PATH: `${crontabStub(root, "entries")}:${process.env.PATH}` });
    const result = runSetup(["dev", "--apply"], env);
    assert.equal(result.status, 0, result.stderr);
    const written = readFileSync(path.join(root, "crontab-written.txt"), "utf8");
    assert.match(written, /MAILTO=ops@example\.invalid/);
    assert.match(written, /0 1 \* \* \* \/usr\/bin\/other-job/);
    assert.equal(written.match(/axoflow-backend-dev nightly backup/g).length, 1);

    const fresh = withRootSub(root, "fresh");
    const empty = setupEnv(fresh, { ...base, AXOFLOW_CRON_FILE: "", PATH: `${crontabStub(fresh, "empty")}:${process.env.PATH}` });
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
      PATH: `${crontabStub(root, "io")}:${process.env.PATH}`,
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
    const result = spawnSync("bash", [path.join(deploy, "backend-backup.sh"), "dev", "nightly"], { encoding: "utf8", env, timeout: LIMIT_MS });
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
  assert.doesNotMatch(read("deploy/backend-deploy.sh"), /-H "Authorization: Bearer \$/, "the token is not written into an argument");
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

// The stub keeps the running commit, the images, and which commits answer in files in `state`. `compose up` records the
// commit in AXOFLOW_BACKEND_IMAGE, and fails for the commits listed in fail-start.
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
case "$1" in
  info) exit 0 ;;
  load) cat >/dev/null; exit 0 ;;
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
  container)
    [[ -f "$state/db-container" ]]
    ;;
  volume)
    [[ -f "$state/volume" ]]
    ;;
  inspect)
    if [[ "$*" == *State.Running* ]]; then
      if [[ -f "$state/running" ]]; then echo true; else echo false; fi
    else
      cat "$state/running" 2>/dev/null
    fi
    exit 0
    ;;
  exec)
    if [[ "$*" == *curl* ]]; then
      running=$(cat "$state/running" 2>/dev/null || true)
      if grep -qx "$running" "$state/healthy" 2>/dev/null; then
        echo '{"result":{"tools":[{"name":"board"},{"name":"step"}]}}'
        exit 0
      fi
      exit 7
    fi
    if [[ "$*" == *pg_dump* ]]; then echo DUMP-BYTES; exit 0; fi
    if [[ "$*" == *pg_restore* ]]; then cat >/dev/null; exit 0; fi
    exit 0
    ;;
  compose)
    if [[ "$*" == *" up -d db"* ]]; then touch "$state/db-container"; exit 0; fi
    commit=\${AXOFLOW_BACKEND_IMAGE##*:}
    if grep -qx "$commit" "$state/fail-start" 2>/dev/null; then exit 1; fi
    echo "$commit" >"$state/running"
    touch "$state/db-container"
    exit 0
    ;;
  *) exit 0 ;;
esac
`,
  );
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
  writeFileSync(path.join(installed, "backend.env"), `AXOFLOW_TOOLS_TOKEN=${token}\nDATABASE_URL=postgres://u:p@127.0.0.1:5432/axoflow\n`);
  chmodSync(path.join(installed, "db.env"), 0o600);
  chmodSync(path.join(installed, "backend.env"), 0o600);
  writeFileSync(path.join(installed, "setup-done"), "done\n");
  writeFileSync(path.join(installed, "incoming", "image.tar.gz"), gzipSync(Buffer.from("image archive stand-in\n")));
  const manifest = ["backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-env.sh", "backend.compose.yml"]
    .map((name) => `${createHash("sha256").update(readFileSync(path.join(installed, name))).digest("hex")}  ${name}\n`)
    .join("");
  writeFileSync(path.join(installed, "incoming", "scripts.sha256"), manifest);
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
    state,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      AXOFLOW_ROOT: root,
      AXOFLOW_DIR: installed,
      AXOFLOW_DOCKER: file,
      AXOFLOW_IMAGE_REPO: "unit-backend",
      AXOFLOW_PROJECT: "unit-project",
      AXOFLOW_DB_CONTAINER: "unit-db",
      AXOFLOW_BACKEND_CONTAINER: "unit-backend-c",
      AXOFLOW_DB_VOLUME: "unit-volume",
      AXOFLOW_PROBE_SECONDS: "4",
    },
  };
}

function deploy_(fixture, commit) {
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
    assert.ok(lines(path.join(root, "docker.log")).some((line) => line.endsWith("up -d db")), "the database is started for its backup");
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
    assert.equal(existsSync(path.join(fixture.installed, "incoming", "image.tar.gz")), false, "the archive is removed");
    assert.equal(existsSync(path.join(fixture.installed, "incoming", "scripts.sha256")), false, "the manifest is removed too, as MEMORIES.md says");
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
