// Tests for scripts/test-env.mjs. They use a fake `docker` command on PATH, so they need no Docker daemon.
// Cargo and npm are faked the same way, so start does not build the backend or Vite.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { withTempDir } from "./temp.mjs";
import { IMAGE, STORAGE_IMAGE } from "../with-test-db.mjs";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "test-env.mjs");

function fakeDocker(dir) {
  const log = path.join(dir, "docker.log");
  const script = `#!/bin/sh
echo "$@" >> "${log}"
case "$1" in
  info) echo 28.0.1; exit 0 ;;
  context) echo unix:///var/run/docker.sock; exit 0 ;;
  run) echo "0123456789abcdef"; exit 0 ;;
  inspect) echo running; exit 0 ;;
  logs) exit 0 ;;
  port)
    case "$*" in
      *9000*) echo "127.0.0.1:60002" ;;
      *) echo "127.0.0.1:60001" ;;
    esac
    exit 0 ;;
  exec) exit 0 ;;
  rm) exit 0 ;;
esac
exit 0
`;
  writeFileSync(path.join(dir, "docker"), script);
  chmodSync(path.join(dir, "docker"), 0o755);
  return log;
}

function fakeCargo(dir) {
  const envLog = path.join(dir, "cargo.env");
  const argLog = path.join(dir, "cargo.args");
  const listener = path.join(dir, "listen-backend.mjs");
  writeFileSync(
    listener,
    `import net from "node:net";
const dash = (process.env.AXOFLOW_DASHBOARD_ADDR || "127.0.0.1:8788").split(":").pop();
const tools = (process.env.AXOFLOW_TOOLS_ADDR || "127.0.0.1:8787").split(":").pop();
net.createServer().listen(Number(dash), "127.0.0.1");
net.createServer().listen(Number(tools), "127.0.0.1");
`,
  );
  const script = `#!/bin/sh
echo "$@" >> "${argLog}"
env | sort > "${envLog}"
case " $* " in
  *" seed-test-env "*) echo "seeded tester@example.com"; exit 0 ;;
  *" serve"*)
    exec ${JSON.stringify(process.execPath)} ${JSON.stringify(listener)}
    ;;
esac
exit 0
`;
  writeFileSync(path.join(dir, "cargo"), script);
  chmodSync(path.join(dir, "cargo"), 0o755);
  return { envLog, argLog };
}

function fakeNpm(dir) {
  const envLog = path.join(dir, "npm.env");
  const argLog = path.join(dir, "npm.args");
  const listener = path.join(dir, "listen-vite.mjs");
  writeFileSync(
    listener,
    `import net from "node:net";
const args = process.argv.slice(2);
const i = args.indexOf("--port");
const port = i >= 0 ? Number(args[i + 1]) : 5173;
net.createServer().listen(port, "127.0.0.1");
`,
  );
  const script = `#!/bin/sh
echo "$@" >> "${argLog}"
env | sort > "${envLog}"
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(listener)} "$@"
`;
  writeFileSync(path.join(dir, "npm"), script);
  chmodSync(path.join(dir, "npm"), 0o755);
  return { envLog, argLog };
}

function binEnv(dir, extra = {}) {
  return {
    ...process.env,
    PATH: `${dir}${path.delimiter}${process.env.PATH}`,
    HOME: dir,
    ...extra,
  };
}

function listen(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function startUntilPrinted(dir, env, timeoutMs = 30_000) {
  const child = spawn(process.execPath, [SCRIPT, "start"], {
    cwd: dir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  const deadline = Date.now() + timeoutMs;
  while (!stdout.includes("http://127.0.0.1:") && Date.now() < deadline) {
    const ended = await Promise.race([exited.then((r) => r), new Promise((r) => setTimeout(() => r(null), 50))]);
    if (ended) {
      return { child, stdout, stderr, exited: Promise.resolve(ended), ended };
    }
  }
  return { child, stdout, stderr, exited, ended: null };
}

function stop(dir, env) {
  return spawnSync(process.execPath, [SCRIPT, "stop"], { cwd: dir, encoding: "utf8", env, timeout: 30_000 });
}

describe("test-env harness", { concurrency: false }, () => {
test("with no docker command, start names Docker and exits non-zero", () => {
  withTempDir((dir) => {
    fakeCargo(dir);
    fakeNpm(dir);
    const result = spawnSync(process.execPath, [SCRIPT, "start"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PATH: dir, HOME: dir },
      timeout: 15_000,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /[Dd]ocker/);
  });
});

test("when the default dashboard port is taken, start picks another and points Vite at it", async () => {
  const server = await listen(8788);
  try {
    await withTempDirAsync(async (dir) => {
      fakeDocker(dir);
      const cargo = fakeCargo(dir);
      fakeNpm(dir);
      const { child, stdout, stderr, exited, ended } = await startUntilPrinted(dir, binEnv(dir));
      assert.equal(ended, null, `start stayed up: ${stdout}\n${stderr}`);
      assert.match(stdout, /http:\/\/127\.0\.0\.1:\d+/);
      const cargoEnv = readFileSync(cargo.envLog, "utf8");
      const addr = /AXOFLOW_DASHBOARD_ADDR=(.+)/.exec(cargoEnv)?.[1]?.trim();
      assert.ok(addr, cargoEnv);
      assert.notEqual(addr, "127.0.0.1:8788");
      assert.match(addr, /^127\.0\.0\.1:\d+$/);
      stop(dir, binEnv(dir));
      await exited;
      child.kill("SIGTERM");
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("start uses the pinned images, distinct names, and stop removes only those names", async () => {
  await withTempDirAsync(async (dir) => {
    const log = fakeDocker(dir);
    const cargo = fakeCargo(dir);
    fakeNpm(dir);
    const { child, stdout, stderr, exited, ended } = await startUntilPrinted(dir, binEnv(dir));
    assert.equal(ended, null, `start stayed up: ${stdout}\n${stderr}`);
    assert.match(stdout, /http:\/\/127\.0\.0\.1:\d+/);
    assert.match(stdout, /tester@example\.com/);
    const calls = readFileSync(log, "utf8");
    assert.ok(calls.includes(IMAGE), "the pinned Postgres image is used");
    assert.ok(calls.includes(STORAGE_IMAGE), "the pinned MinIO image is used");
    assert.match(calls, /run --detach --name axoflow-env-[0-9a-f]+ /);
    assert.match(calls, /--label axoflow-env/);
    assert.doesNotMatch(calls, /--name axoflow-test-/);
    const cargoEnv = readFileSync(cargo.envLog, "utf8");
    assert.equal(cargoEnv.includes("ANTHROPIC_API_KEY="), false);
    assert.match(cargoEnv, /AXOFLOW_STATIONS=stand-in/);
    const stopped = stop(dir, binEnv(dir));
    assert.equal(stopped.status, 0, stopped.stderr);
    await exited;
    child.kill("SIGTERM");
    const rms = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("rm -f "));
    assert.ok(rms.length >= 2, "both containers are removed by name");
    for (const line of rms) {
      assert.match(line, /rm -f axoflow-env-/);
      assert.doesNotMatch(line, /axoflow-test-/);
    }
  });
});

test("ambient AXOFLOW_*, ANTHROPIC_*, DATABASE_URL and PG* are not passed to children", async () => {
  await withTempDirAsync(async (dir) => {
    fakeDocker(dir);
    const cargo = fakeCargo(dir);
    const npm = fakeNpm(dir);
    const env = binEnv(dir, {
      AXOFLOW_FOO: "ambient",
      AXOFLOW_PULL_JOBS: "on",
      ANTHROPIC_API_KEY: "sk-ant-real-looking-key",
      ANTHROPIC_BASE_URL: "https://example.invalid",
      DATABASE_URL: "postgres://other@203.0.113.7:5432/leak",
      PGHOST: "elsewhere",
      PGPASSWORD: "leaked",
    });
    const { child, stdout, stderr, exited, ended } = await startUntilPrinted(dir, env);
    assert.equal(ended, null, `start stayed up: ${stdout}\n${stderr}`);
    const cargoEnv = readFileSync(cargo.envLog, "utf8");
    const npmEnv = readFileSync(npm.envLog, "utf8");
    for (const text of [cargoEnv, npmEnv]) {
      assert.equal(text.includes("AXOFLOW_FOO="), false);
      assert.equal(text.includes("AXOFLOW_PULL_JOBS="), false);
      assert.equal(text.includes("ANTHROPIC_API_KEY="), false);
      assert.equal(text.includes("ANTHROPIC_BASE_URL="), false);
      assert.equal(text.includes("PGHOST="), false);
      assert.equal(text.includes("PGPASSWORD="), false);
    }
    assert.match(cargoEnv, /DATABASE_URL=postgres:\/\/[^@]+@127\.0\.0\.1:/);
    assert.equal(cargoEnv.includes("203.0.113.7"), false);
    assert.equal(npmEnv.includes("ANTHROPIC_API_KEY="), false);
    stop(dir, env);
    await exited;
    child.kill("SIGTERM");
  });
});

test("a second start while one run is recorded is refused", async () => {
  await withTempDirAsync(async (dir) => {
    fakeDocker(dir);
    fakeCargo(dir);
    fakeNpm(dir);
    const env = binEnv(dir);
    const first = await startUntilPrinted(dir, env);
    assert.equal(first.ended, null, `first start stayed up: ${first.stdout}\n${first.stderr}`);
    const second = spawnSync(process.execPath, [SCRIPT, "start"], {
      cwd: dir,
      encoding: "utf8",
      env,
      timeout: 15_000,
    });
    assert.notEqual(second.status, 0);
    assert.match(`${second.stdout}${second.stderr}`, /already running|stop first/i);
    stop(dir, env);
    await first.exited;
    first.child.kill("SIGTERM");
  });
});
});

async function withTempDirAsync(fn) {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const os = await import("node:os");
  const dir = mkdtempSync(path.join(os.tmpdir(), "axoflow env "));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
