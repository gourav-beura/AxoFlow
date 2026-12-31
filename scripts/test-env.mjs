// Starts and stops a disposable loopback stack: Postgres, MinIO, the backend and the Vite dashboard.
// Containers reuse the pinned images from with-test-db.mjs under distinct names (`axoflow-env-*`), so a concurrent
// `npm run check` is left alone. Stop removes only this run's names. docs/adr/0071-test-env-harness.md
//
// Usage: node scripts/test-env.mjs start | stop
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDocker, dockerEndpoint, IMAGE, isLocalEndpoint, STORAGE_IMAGE } from "./with-test-db.mjs";

export const LABEL = "axoflow-env";
export const EMAIL = "tester@example.com";
const HARNESS_CONTAINER = /^axoflow-env-[0-9a-f]+(-minio)?$/;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORAGE_READY =
  'MC_HOST_local="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000" mc --config-dir /tmp/.mc ls local';
const DEFAULT_WAIT_MS = 90_000;
const POLL_MS = 500;
const DEFAULT_TOOLS_PORT = 8787;
const DEFAULT_DASHBOARD_PORT = 8788;
const DEFAULT_VITE_PORT = 5173;

export function scrubChildEnv(env) {
  const out = { ...env };
  for (const name of Object.keys(out)) {
    if (
      name === "DATABASE_URL" ||
      name.startsWith("PG") ||
      name.startsWith("AXOFLOW_") ||
      name.startsWith("ANTHROPIC_") ||
      name === "GLITCHTIP_DSN" ||
      name.startsWith("UMAMI_")
    ) {
      delete out[name];
    }
  }
  return withRustupEnv(out);
}

function existingDir(dir) {
  try {
    return Boolean(dir) && lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function findRustupHome(env) {
  if (env.RUSTUP_HOME && existingDir(env.RUSTUP_HOME)) return env.RUSTUP_HOME;
  if (env.HOME) {
    const fromHome = path.join(env.HOME, ".rustup");
    if (existingDir(fromHome)) return fromHome;
  }
  try {
    const fromPasswd = path.join(os.userInfo().homedir, ".rustup");
    if (existingDir(fromPasswd)) return fromPasswd;
  } catch {
    // no passwd home
  }
  if (existingDir("/usr/local/rustup")) return "/usr/local/rustup";
  return undefined;
}

function findCargoHome(env) {
  if (env.CARGO_HOME && existingDir(env.CARGO_HOME)) return env.CARGO_HOME;
  if (env.HOME) {
    const fromHome = path.join(env.HOME, ".cargo");
    if (existingDir(fromHome)) return fromHome;
  }
  try {
    const fromPasswd = path.join(os.userInfo().homedir, ".cargo");
    if (existingDir(fromPasswd)) return fromPasswd;
  } catch {
    // no passwd home
  }
  if (existingDir("/usr/local/cargo")) return "/usr/local/cargo";
  return undefined;
}

// rustup reads the default toolchain from RUSTUP_HOME, or from $HOME/.rustup.
// A caller that overrides HOME must still reach the installed toolchain.
export function withRustupEnv(env) {
  const out = { ...env };
  const rustupHome = findRustupHome(out);
  if (rustupHome) out.RUSTUP_HOME = rustupHome;
  const cargoHome = findCargoHome(out);
  if (cargoHome) out.CARGO_HOME = cargoHome;
  return out;
}

export function statePath(cwd = process.cwd()) {
  const id = createHash("sha256").update(realpathSync(cwd)).digest("hex").slice(0, 16);
  return path.join(os.tmpdir(), `axoflow-env-${id}.json`);
}

function ownedStateFile(file) {
  let st;
  try {
    st = lstatSync(file);
  } catch {
    return false;
  }
  if (st.isSymbolicLink() || !st.isFile()) return false;
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) return false;
  return true;
}

function readState(cwd) {
  const file = statePath(cwd);
  if (!existsSync(file)) return null;
  if (!ownedStateFile(file)) {
    throw new Error("the recorded test-env run is not a regular file owned by this user");
  }
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function claimState(cwd, state) {
  const file = statePath(cwd);
  let fd;
  try {
    fd = openSync(file, "wx");
  } catch (error) {
    if (error && error.code === "EEXIST") {
      throw new Error("a test-env run is already recorded; run stop first");
    }
    throw error;
  }
  try {
    writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`);
  } finally {
    closeSync(fd);
  }
}

function writeState(cwd, state) {
  writeFileSync(statePath(cwd), `${JSON.stringify(state, null, 2)}\n`);
}

function clearState(cwd) {
  const file = statePath(cwd);
  if (!existsSync(file)) return;
  if (!ownedStateFile(file)) {
    throw new Error("the recorded test-env run is not a regular file owned by this user");
  }
  unlinkSync(file);
}

function docker(args, env) {
  return spawnSync("docker", args, { encoding: "utf8", env });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lastLine(text) {
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  const failed = lines.filter((line) => /error/i.test(line));
  if (failed.length > 0) return failed[failed.length - 1];
  return lines.length > 0 ? lines[lines.length - 1] : "";
}

function dockerRun(args, env) {
  return new Promise((resolve) => {
    const child = spawn("docker", args, { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on("error", (error) => resolve({ status: 1, stderr: error.message }));
    child.on("close", (code) => resolve({ status: code ?? 1, stderr }));
  });
}

async function publishedPort(name, env, containerPort, what) {
  const deadline = Date.now() + 10_000;
  let out = { status: 1, stdout: "", stderr: "" };
  while (Date.now() < deadline) {
    out = docker(["port", name, containerPort], env);
    const match = /127\.0\.0\.1:(\d+)/.exec(out.stdout ?? "");
    if (out.status === 0 && match) return Number(match[1]);
    await sleep(POLL_MS);
  }
  const said = `${out.stdout ?? ""}${out.stderr ?? ""}`.trim().replace(/\s+/g, " ");
  throw new Error(`could not read the port of the ${what}${said ? `: docker port said ${said}` : ""}`);
}

function lastLogLine(name, env) {
  const logs = docker(["logs", "--tail", "20", name], env);
  return lastLine(`${logs.stdout ?? ""}${logs.stderr ?? ""}`);
}

async function waitForPostgres(name, env, waitMs) {
  process.stderr.write("waiting for the test-env database to accept connections\n");
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const ready = docker(["exec", name, "pg_isready", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres"], env);
    if (ready.status === 0) return;
    const state = (docker(["inspect", "--format", "{{.State.Status}}", name], env).stdout ?? "").trim();
    if (state === "exited" || state === "dead") {
      const reason = lastLogLine(name, env);
      throw new Error(
        `the test-env database container stopped (state ${state}) before Postgres answered${reason ? `: ${reason}` : ""}`,
      );
    }
    await sleep(POLL_MS);
  }
  const state = (docker(["inspect", "--format", "{{.State.Status}}", name], env).stdout ?? "").trim();
  const reason = lastLogLine(name, env);
  throw new Error(
    `the test-env database did not start in time (state ${state || "unknown"})${reason ? `: ${reason}` : ""}`,
  );
}

async function waitForStorage(name, env, waitMs) {
  const deadline = Date.now() + waitMs;
  let state = "";
  while (Date.now() < deadline) {
    if (docker(["exec", name, "sh", "-c", STORAGE_READY], env).status === 0) return;
    state = (docker(["inspect", "--format", "{{.State.Status}}", name], env).stdout ?? "").trim();
    if (state === "exited" || state === "dead") break;
    await sleep(POLL_MS);
  }
  const reason = lastLogLine(name, env);
  throw new Error(
    `the test-env file store did not start (state ${state || "unknown"})${reason ? `: ${reason}` : ""}`,
  );
}

function harnessContainer(name) {
  return typeof name === "string" && HARNESS_CONTAINER.test(name);
}

function removeContainer(name, env) {
  if (!harnessContainer(name)) {
    process.stderr.write(
      `refusing to remove ${JSON.stringify(name)}: not this run's axoflow-env-* container\n`,
    );
    return;
  }
  const removed = docker(["rm", "-f", name], env);
  if (removed.status !== 0) {
    process.stderr.write(
      `could not remove the test-env container ${name}; remove it with: docker rm -f ${name}\n` +
        `to list leftover test-env containers: docker ps -a --filter label=${LABEL}\n`,
    );
  }
}

function pickFreePort(preferred) {
  return new Promise((resolve, reject) => {
    const first = net.createServer();
    first.once("error", () => {
      const any = net.createServer();
      any.once("error", reject);
      any.listen(0, "127.0.0.1", () => {
        const { port } = any.address();
        any.close(() => resolve(port));
      });
    });
    first.listen(preferred, "127.0.0.1", () => {
      first.close(() => resolve(preferred));
    });
  });
}

async function waitForListen(port, waitMs, what) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const open = await new Promise((resolve) => {
      const socket = net.connect({ host: "127.0.0.1", port }, () => {
        socket.end();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
    if (open) return;
    await sleep(50);
  }
  throw new Error(`${what} did not listen on 127.0.0.1:${port}`);
}

function waitUntilListening(child, port, waitMs, what) {
  return new Promise((resolve, reject) => {
    const onExit = (code, signal) => {
      reject(new Error(`${what} exited before it listened (${signal || code})`));
    };
    child.once("exit", onExit);
    waitForListen(port, waitMs, what).then(
      () => {
        child.off("exit", onExit);
        resolve();
      },
      (error) => {
        child.off("exit", onExit);
        reject(error);
      },
    );
  });
}

function ownedPid(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  if (typeof process.getuid !== "function") return true;
  try {
    return lstatSync(`/proc/${pid}`).uid === process.getuid();
  } catch {
    return false;
  }
}

function killPid(pid) {
  if (!ownedPid(pid)) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
}

function spawnLogged(command, args, env) {
  return spawn(command, args, {
    cwd: ROOT,
    env,
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
}

function runSync(command, args, env) {
  return spawnSync(command, args, { cwd: ROOT, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export async function main(argv, baseEnv = process.env, cwd = process.cwd()) {
  const action = argv[0];
  if (action !== "start" && action !== "stop") {
    throw new Error("usage: node scripts/test-env.mjs start | stop");
  }
  if (action === "stop") {
    stopRun(cwd, baseEnv);
    return 0;
  }
  return startRun(cwd, baseEnv);
}

function stopRun(cwd, baseEnv) {
  const state = readState(cwd);
  if (!state) {
    process.stderr.write("no test-env run is recorded\n");
    return;
  }
  if (!harnessContainer(state.postgres) || !harnessContainer(state.minio)) {
    throw new Error("the recorded test-env run does not name this run's axoflow-env-* containers");
  }
  killPid(state.backendPid);
  killPid(state.vitePid);
  const env = scrubChildEnv(baseEnv);
  removeContainer(state.minio, env);
  removeContainer(state.postgres, env);
  clearState(cwd);
}

async function startRun(cwd, baseEnv) {
  const env = { ...baseEnv };
  let endpoint = dockerEndpoint(env);
  if (endpoint === "") {
    checkDocker(env);
    endpoint = dockerEndpoint(env);
  }
  if (!isLocalEndpoint(endpoint)) {
    throw new Error(
      `the Docker endpoint ${JSON.stringify(endpoint)} is not on this machine: the test-env containers are started only on a local Docker`,
    );
  }
  checkDocker(env);

  const waitMs = Number(baseEnv.AXOFLOW_TEST_DB_WAIT_MS) > 0 ? Number(baseEnv.AXOFLOW_TEST_DB_WAIT_MS) : DEFAULT_WAIT_MS;
  const toolsPort = await pickFreePort(DEFAULT_TOOLS_PORT);
  const dashboardPort = await pickFreePort(DEFAULT_DASHBOARD_PORT);
  const vitePort = await pickFreePort(DEFAULT_VITE_PORT);
  const id = randomBytes(6).toString("hex");
  const postgres = `axoflow-env-${id}`;
  const minio = `${postgres}-minio`;
  const password = randomBytes(24).toString("hex");
  const storageKey = `test${randomBytes(6).toString("hex")}`;
  const storageSecret = randomBytes(24).toString("hex");
  const token = randomBytes(24).toString("hex");
  claimState(cwd, { postgres, minio, starting: true });

  const dockerEnv = scrubChildEnv(env);
  let backend;
  let vite;
  try {
    const started = await dockerRun(
      [
        "run",
        "--detach",
        "--name",
        postgres,
        "--label",
        LABEL,
        "--tmpfs",
        "/var/lib/postgresql",
        "--publish",
        "127.0.0.1::5432",
        "--env",
        "POSTGRES_PASSWORD",
        IMAGE,
      ],
      { ...dockerEnv, POSTGRES_PASSWORD: password },
    );
    if (started.status !== 0) {
      const reason = lastLine(started.stderr);
      throw new Error(
        `the test-env database could not be started${reason ? `: ${reason}` : ""}; check that Docker can run the postgres image`,
      );
    }
    await waitForPostgres(postgres, dockerEnv, waitMs);
    const dbPort = await publishedPort(postgres, dockerEnv, "5432/tcp", "test-env database");
    const store = await dockerRun(
      [
        "run",
        "--detach",
        "--name",
        minio,
        "--label",
        LABEL,
        "--tmpfs",
        "/data:mode=1777",
        "--publish",
        "127.0.0.1::9000",
        "--env",
        "MINIO_ROOT_USER",
        "--env",
        "MINIO_ROOT_PASSWORD",
        "--env",
        "MINIO_BROWSER",
        STORAGE_IMAGE,
        "server",
        "/data",
      ],
      {
        ...dockerEnv,
        MINIO_ROOT_USER: storageKey,
        MINIO_ROOT_PASSWORD: storageSecret,
        MINIO_BROWSER: "off",
      },
    );
    if (store.status !== 0) {
      const reason = lastLine(store.stderr);
      throw new Error(
        `the test-env file store could not be started${reason ? `: ${reason}` : ""}; check that Docker can run the minio image`,
      );
    }
    await waitForStorage(minio, dockerEnv, waitMs);
    const storagePort = await publishedPort(minio, dockerEnv, "9000/tcp", "test-env file store");

    const childEnv = {
      ...scrubChildEnv(env),
      DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${dbPort}/postgres`,
      AXOFLOW_TOOLS_TOKEN: token,
      AXOFLOW_STATIONS: "stand-in",
      AXOFLOW_TEST_ENV: "1",
      AXOFLOW_DASHBOARD_LOGIN: EMAIL,
      AXOFLOW_DASHBOARD_ADDR: `127.0.0.1:${dashboardPort}`,
      AXOFLOW_TOOLS_ADDR: `127.0.0.1:${toolsPort}`,
      AXOFLOW_STORAGE_ENDPOINT: `http://127.0.0.1:${storagePort}`,
      AXOFLOW_STORAGE_BUCKET: "axoflow-env",
      AXOFLOW_STORAGE_ACCESS_KEY: storageKey,
      AXOFLOW_STORAGE_SECRET_KEY: storageSecret,
    };

    const seeded = runSync("cargo", ["run", "-q", "-p", "axoflow-backend", "--locked", "--", "seed-test-env"], childEnv);
    if (seeded.status !== 0) {
      const said = `${seeded.stdout ?? ""}${seeded.stderr ?? ""}`.trim();
      throw new Error(`seed-test-env failed${said ? `: ${lastLine(said)}` : ""}`);
    }
    const printedEmail = /seeded\s+(\S+@\S+)/.exec(lastLine(seeded.stdout ?? ""))?.[1];
    if (!printedEmail) {
      throw new Error("seed-test-env did not print the sign-in email");
    }
    childEnv.AXOFLOW_DASHBOARD_LOGIN = printedEmail;

    backend = spawnLogged("cargo", ["run", "-q", "-p", "axoflow-backend", "--locked", "--", "serve"], childEnv);
    await waitUntilListening(backend, dashboardPort, waitMs, "the backend dashboard");
    vite = spawnLogged(
      "npm",
      [
        "run",
        "dev",
        "--workspace",
        "@axoflow/dashboard",
        "--",
        "--host",
        "127.0.0.1",
        "--port",
        String(vitePort),
        "--strictPort",
      ],
      childEnv,
    );
    await waitUntilListening(vite, vitePort, waitMs, "the Vite dashboard");

    writeState(cwd, {
      postgres,
      minio,
      backendPid: backend.pid,
      vitePid: vite.pid,
      dashboardPort,
      toolsPort,
      vitePort,
    });
    process.stdout.write(`http://127.0.0.1:${vitePort}  ${printedEmail}\n`);

    const finished = await new Promise((resolve) => {
      const onStop = (signal) => resolve(signal);
      process.once("SIGINT", () => onStop("SIGINT"));
      process.once("SIGTERM", () => onStop("SIGTERM"));
      process.once("SIGHUP", () => onStop("SIGHUP"));
      backend.once("exit", () => onStop(null));
      vite.once("exit", () => onStop(null));
    });
    if (finished) {
      killPid(backend.pid);
      killPid(vite.pid);
    }
    return finished === "SIGINT" ? 130 : finished === "SIGTERM" ? 143 : finished === "SIGHUP" ? 129 : 0;
  } finally {
    killPid(backend?.pid);
    killPid(vite?.pid);
    removeContainer(minio, dockerEnv);
    removeContainer(postgres, dockerEnv);
    clearState(cwd);
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (status) => {
      process.exitCode = status;
    },
    (error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    },
  );
}
