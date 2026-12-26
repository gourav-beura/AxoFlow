// Tests for scripts/with-test-db.mjs. They use a fake `docker` command on PATH, so they need no Docker daemon.
// The fake records each call and answers as Docker would, so the script's order of steps, the endpoint rule, the
// environment it hands the command and the removal of the container can be checked.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withTempDir } from "./temp.mjs";
import { IMAGE, isLocalEndpoint, scrubbedEnv, STORAGE_IMAGE } from "../with-test-db.mjs";

// The remote check sets this for the whole run; these tests are about the Docker path unless they set it themselves.
delete process.env.AXOFLOW_EXTERNAL_TEST_DB;
delete process.env.AXOFLOW_EXTERNAL_TEST_STORAGE;

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "with-test-db.mjs");

// A fake docker. `mode` picks what `info` and the endpoint answer; `port` is what `docker port` prints.
function fakeDocker(
  dir,
  {
    info = "ok",
    endpoint = "unix:///var/run/docker.sock",
    port = 54321,
    readyAfter = 0,
    run = 'echo "0123456789abcdef"; exit 0',
    rmStatus = 0,
    portFailures = 0,
    state = "running",
    logs = "",
  } = {},
) {
  const log = path.join(dir, "calls.log");
  const script = `#!/bin/sh
echo "$@" >> "${log}"
case "$1" in
  info)
    ${info === "ok" ? "echo 28.0.1; exit 0" : "echo 'Cannot connect to the Docker daemon' >&2; exit 1"} ;;
  context)
    echo "${endpoint}"; exit 0 ;;
  run)
    ${run} ;;
  inspect)
    echo "${state}"; exit 0 ;;
  logs)
    printf '%s\n' "${logs}"; exit 0 ;;
  port)
    n=$(cat "${path.join(dir, "port-count")}" 2>/dev/null || echo 0)
    n=$((n + 1)); echo $n > "${path.join(dir, "port-count")}"
    if [ "$n" -le ${portFailures} ]; then echo "Error: no public port" >&2; exit 1; fi
    echo "127.0.0.1:${port}"; echo "[::1]:${port}"; exit 0 ;;
  exec)
    n=$(cat "${path.join(dir, "ready-count")}" 2>/dev/null || echo 0)
    n=$((n + 1)); echo $n > "${path.join(dir, "ready-count")}"
    if [ "$n" -gt ${readyAfter} ]; then exit 0; fi
    exit 2 ;;
  rm)
    exit ${rmStatus} ;;
esac
exit 0
`;
  const file = path.join(dir, "docker");
  writeFileSync(file, script);
  chmodSync(file, 0o755);
  return log;
}

function run(dir, args, env = {}) {
  const base = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, ...env };
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: base, timeout: 60_000 });
}

test("the endpoint rule accepts only this machine", () => {
  assert.equal(isLocalEndpoint("unix:///var/run/docker.sock"), true);
  assert.equal(isLocalEndpoint("unix:///Users/someone/.docker/run/docker.sock"), true);
  assert.equal(isLocalEndpoint("tcp://127.0.0.1:2375"), true);
  assert.equal(isLocalEndpoint("tcp://localhost:2375"), true);
  assert.equal(isLocalEndpoint("tcp://[::1]:2375"), true);
  assert.equal(isLocalEndpoint("tcp://203.0.113.7:2376"), false);
  assert.equal(isLocalEndpoint("ssh://user@second-server"), false);
  assert.equal(isLocalEndpoint(""), false);
});

test("the command never sees DATABASE_URL or a PG* variable", () => {
  const scrubbed = scrubbedEnv({ DATABASE_URL: "x", PGHOST: "y", PGPASSWORD: "z", pgport: "keep", HOME: "/h" });
  assert.equal("DATABASE_URL" in scrubbed, false);
  assert.equal("PGHOST" in scrubbed, false);
  assert.equal("PGPASSWORD" in scrubbed, false);
  assert.equal(scrubbed.HOME, "/h");
});

test("AC16: with no docker command, the script says to install Docker Desktop and exits non-zero", () => {
  withTempDir((dir) => {
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"], { PATH: dir });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /install Docker Desktop/);
  });
});

test("AC16: with a stopped daemon, the script says to start Docker Desktop and runs no command", () => {
  withTempDir((dir) => {
    const log = fakeDocker(dir, { info: "down" });
    const marker = path.join(dir, "ran");
    const result = run(dir, ["--", "node", "-e", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /start Docker Desktop/);
    assert.equal(existsSync(marker), false, "the command did not run");
    assert.equal(existsSync(log) && readFileSync(log, "utf8").includes("run "), false, "no container was started");
  });
});

test("AC17: a remote Docker endpoint is refused before any container starts", () => {
  withTempDir((dir) => {
    const log = fakeDocker(dir);
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"], { DOCKER_HOST: "tcp://203.0.113.7:2376" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not on this machine/);
    assert.equal(existsSync(log), false, "docker was not called");
  });
});

test("AC17: the command gets a loopback address, no DATABASE_URL or PG* variable, and its own exit status", () => {
  withTempDir((dir) => {
    const log = fakeDocker(dir, { port: 60001 });
    const probe = path.join(dir, "probe.mjs");
    writeFileSync(
      probe,
      `const url = process.env.AXOFLOW_TEST_DATABASE_URL ?? "";
       const leak = Object.keys(process.env).filter((k) => k === "DATABASE_URL" || k.startsWith("PG"));
       const ok = url.startsWith("postgres://postgres:") && url.includes("@127.0.0.1:60001/") && leak.length === 0;
       console.log(JSON.stringify({ ok, leak }));
       process.exit(ok ? 3 : 4);`,
    );
    const result = run(dir, ["--", "node", probe], { DATABASE_URL: "postgres://other", PGHOST: "elsewhere" });
    assert.equal(result.status, 3, `the command's status comes back: ${result.stdout} ${result.stderr}`);
    assert.match(result.stdout, /"ok":true/);
    const calls = readFileSync(log, "utf8");
    assert.match(calls, new RegExp(`run --detach --name axoflow-test-[0-9a-f]+ --label axoflow-test`));
    assert.ok(calls.includes(IMAGE), "the pinned image is used");
    assert.match(calls, /rm -f axoflow-test-[0-9a-f]+/, "the container is removed after the command");
  });
});

test("AC17: a command that passes still removes the container", () => {
  withTempDir((dir) => {
    const log = fakeDocker(dir);
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"]);
    assert.equal(result.status, 0);
    assert.match(readFileSync(log, "utf8"), /rm -f axoflow-test-/);
  });
});

test("the script waits for Postgres over TCP before it runs the command", () => {
  withTempDir((dir) => {
    const log = fakeDocker(dir, { readyAfter: 2 });
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"]);
    assert.equal(result.status, 0);
    const execs = readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("exec ") && !line.includes("-minio sh -c"));
    assert.ok(execs.length >= 3, "pg_isready was tried until it answered");
    assert.ok(execs.every((line) => line.includes("pg_isready -h 127.0.0.1")), "the check is over TCP");
  });
});

test("the command's own usage is required", () => {
  withTempDir((dir) => {
    fakeDocker(dir);
    const result = run(dir, []);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /usage:/);
  });
});

test("AC17: an interrupted run stops the command and still removes the container", async () => {
  await withTempDirAsync(async (dir) => {
    const log = fakeDocker(dir);
    const marker = path.join(dir, "child-started");
    const child = `require("fs").writeFileSync(${JSON.stringify(marker)}, "x"); setTimeout(() => {}, 60000);`;
    const script = spawn(process.execPath, [SCRIPT, "--", process.execPath, "-e", child], {
      env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
      stdio: "ignore",
    });
    const exited = new Promise((resolve) => script.on("exit", (code, signal) => resolve({ code, signal })));
    const deadline = Date.now() + 30_000;
    while (!existsSync(marker) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(existsSync(marker), "the command started");
    script.kill("SIGTERM");
    await exited;
    assert.match(readFileSync(log, "utf8"), /rm -f axoflow-test-/, "the container was removed");
  });
});

// Starts the script and waits until the fake docker has logged `marker` (a call, such as `run`).
async function startScript(dir, args, marker, env = {}) {
  const script = spawn(process.execPath, [SCRIPT, ...args], {
    env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  script.stderr.on("data", (chunk) => (stderr += chunk));
  const exited = new Promise((resolve) => script.on("exit", (code, signal) => resolve({ code, signal, stderr })));
  const log = path.join(dir, "calls.log");
  const deadline = Date.now() + 30_000;
  while (!(existsSync(log) && readFileSync(log, "utf8").includes(marker)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { script, exited, log };
}

test("the output of docker run, such as the image pull, is shown while it runs", () => {
  withTempDir((dir) => {
    fakeDocker(dir, { run: 'echo "Pulling fs layer" >&2; echo "0123456789abcdef"; exit 0' });
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"]);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /Pulling fs layer/, "the pull is not hidden");
  });
});

test("a failed docker run says why, not only what to check", () => {
  withTempDir((dir) => {
    fakeDocker(dir, { run: 'echo "docker: pull access denied for postgres" >&2; exit 1' });
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /pull access denied/, "Docker's own error is kept");
  });
});

test("a removal that fails names this run's container and no other", () => {
  withTempDir((dir) => {
    const log = fakeDocker(dir, { rmStatus: 1 });
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"]);
    const name = /rm -f (axoflow-test-[0-9a-f]+)/.exec(readFileSync(log, "utf8"))?.[1];
    assert.ok(name, "the container was removed by name");
    assert.ok(result.stderr.includes(`docker rm -f ${name}`), `the message names ${name}`);
    assert.doesNotMatch(result.stderr, /docker ps -aq/, "no command removes every test container");
  });
});

test("AC17: a SIGTERM while docker run is still going stops it and removes the container", async () => {
  await withTempDirAsync(async (dir) => {
    const log = fakeDocker(dir, { run: 'echo "pulling" >&2; exec sleep 30' });
    const { script, exited } = await startScript(dir, ["--", "node", "-e", "process.exit(0)"], "run --detach");
    script.kill("SIGTERM");
    const { code, signal } = await exited;
    assert.ok(code === 143 || signal === "SIGTERM", `the script ends with SIGTERM (${code}, ${signal})`);
    assert.match(readFileSync(log, "utf8"), /rm -f axoflow-test-/, "the container was removed");
  });
});

test("AC17: a SIGHUP (a closed terminal) during the command stops it and removes the container", async () => {
  await withTempDirAsync(async (dir) => {
    const log = fakeDocker(dir);
    const marker = path.join(dir, "child-started");
    const child = `require("fs").writeFileSync(${JSON.stringify(marker)}, "x"); setTimeout(() => {}, 60000);`;
    const { script, exited } = await startScript(dir, ["--", process.execPath, "-e", child], "run --detach");
    const deadline = Date.now() + 30_000;
    while (!existsSync(marker) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    script.kill("SIGHUP");
    await exited;
    assert.match(readFileSync(log, "utf8"), /rm -f axoflow-test-/, "the container was removed");
  });
});

async function withTempDirAsync(fn) {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const os = await import("node:os");
  const dir = mkdtempSync(path.join(os.tmpdir(), "axoflow check "));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a failed docker run names Docker's error line, not its help hint", () => {
  withTempDir((dir) => {
    fakeDocker(dir, {
      run: 'echo "docker: Error response from daemon: pull access denied for postgres" >&2; echo "Run \'docker run --help\' for more information" >&2; exit 125',
    });
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"]);
    assert.notEqual(result.status, 0);
    // The message the script ends with must carry the line that says what went wrong, not the help hint after it.
    const message = result.stderr.split("\n").find((line) => line.startsWith("the test database could not be started"));
    assert.ok(message, `the script reports the failure: ${result.stderr}`);
    assert.match(message, /Error response from daemon: pull access denied/, "the reported reason keeps the error line");
  });
});

test("while Postgres starts, the script says so, and a container that exited says why", () => {
  withTempDir((dir) => {
    fakeDocker(dir, { readyAfter: 1_000_000, state: "exited", logs: "initdb: error: could not create directory" });
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /waiting for the test database/, "the wait is not silent");
    assert.match(result.stderr, /exited/, "the container's state is given");
    assert.match(result.stderr, /initdb: error: could not create directory/, "the reason in the container's log is given");
  });
});

test("a database that never answers is reported with its state and log, after the wait", () => {
  withTempDir((dir) => {
    fakeDocker(dir, { readyAfter: 1_000_000, state: "running", logs: "LOG: waiting for connections" });
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"], { AXOFLOW_TEST_DB_WAIT_MS: "1500" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /did not start in time/);
    assert.match(result.stderr, /state running/);
    assert.match(result.stderr, /LOG: waiting for connections/);
  });
});

test("a SIGTERM while the published port is being read stops the command from starting", async () => {
  await withTempDirAsync(async (dir) => {
    const log = fakeDocker(dir, { portFailures: 5 });
    const marker = path.join(dir, "command-started");
    const child = `require("fs").writeFileSync(${JSON.stringify(marker)}, "x");`;
    const { script, exited } = await startScript(dir, ["--", process.execPath, "-e", child], "port axoflow-test-");
    script.kill("SIGTERM");
    const { code, signal } = await exited;
    assert.ok(code === 143 || signal === "SIGTERM", `the script ends with SIGTERM (${code}, ${signal})`);
    assert.equal(existsSync(marker), false, "the command did not start after the interrupt");
    assert.match(readFileSync(log, "utf8"), /rm -f axoflow-test-/, "the container was removed");
  });
});


test("an external database on loopback is passed on, and docker is not called", () => {
  withTempDir((dir) => {
    const log = fakeDocker(dir);
    const url = "postgres://postgres:secret@127.0.0.1:5432/postgres";
    const script = `process.exit(process.env.AXOFLOW_TEST_DATABASE_URL === "${url}" ? 0 : 3)`;
    const result = run(dir, ["--", "node", "-e", script], { AXOFLOW_EXTERNAL_TEST_DB: url });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(log), false, "docker was not called");
  });
});

test("an external database that is not on loopback is refused", () => {
  withTempDir((dir) => {
    fakeDocker(dir);
    const url = "postgres://postgres:secret@203.0.113.7:5432/postgres";
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"], { AXOFLOW_EXTERNAL_TEST_DB: url });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /on 127\.0\.0\.1/);
  });
});

const PINNED_STORE = /cgr\.dev\/chainguard\/minio@sha256:[0-9a-f]{64}/;

test("the command also gets a throwaway file store on loopback, and both containers are removed", () => {
  withTempDir((dir) => {
    const log = fakeDocker(dir, { port: 60002 });
    const script = `const u = process.env.AXOFLOW_TEST_STORAGE_URL ?? "";
      process.exit(/^http:\\/\\/test[0-9a-f]+:[0-9a-f]+@127\\.0\\.0\\.1:60002$/.test(u) ? 0 : 3)`;
    const result = run(dir, ["--", "node", "-e", script]);
    assert.equal(result.status, 0, result.stderr);
    const calls = readFileSync(log, "utf8");
    assert.match(calls, /run --detach --name axoflow-test-[0-9a-f]+-minio --label axoflow-test/);
    assert.ok(calls.includes(`${STORAGE_IMAGE} server /data`), "the pinned store image is run");
    assert.match(calls, /rm -f axoflow-test-[0-9a-f]+-minio/);
    assert.match(calls, /rm -f axoflow-test-[0-9a-f]+\n/);
    assert.doesNotMatch(calls, /MINIO_ROOT_PASSWORD=/, "the password is in no argument");
  });
});

test("the server, the tests and the remote check run one file store image", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  for (const file of ["deploy/backend-env.sh", "deploy/remote-check.sh"]) {
    const found = PINNED_STORE.exec(readFileSync(path.join(root, file), "utf8"))?.[0];
    assert.equal(found, STORAGE_IMAGE, file);
  }
});

test("an external file store that is not on loopback is refused", () => {
  withTempDir((dir) => {
    fakeDocker(dir);
    const result = run(dir, ["--", "node", "-e", "process.exit(0)"], {
      AXOFLOW_EXTERNAL_TEST_DB: "postgres://postgres:secret@127.0.0.1:5432/postgres",
      AXOFLOW_EXTERNAL_TEST_STORAGE: "http://key:secret@203.0.113.7:9000",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /@127\.0\.0\.1:port/);
  });
});
