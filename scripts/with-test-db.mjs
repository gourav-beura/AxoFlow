// Runs a command against a throwaway Postgres container and a throwaway MinIO container. Each has a random name, a
// random password, the label `axoflow-test`, its data in memory only, and a random port on 127.0.0.1. Both are removed
// when the command ends, whether it passes, fails or is interrupted. The command gets the addresses as
// AXOFLOW_TEST_DATABASE_URL and AXOFLOW_TEST_STORAGE_URL, and never sees DATABASE_URL or any PG* variable
// (docs/adr/0033-postgres-adapter-and-stage-rules.md, docs/adr/0049-resume-files-in-minio.md).
//
// Usage: node scripts/with-test-db.mjs -- <command> [arguments]
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Postgres 18.7 on bookworm, pinned by digest. It is the only version the tests are run against.
export const IMAGE =
  "postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0";
// The object store, pinned by digest: the image the server runs.
export const STORAGE_IMAGE =
  "cgr.dev/chainguard/minio@sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7";
export const LABEL = "axoflow-test";
// Lists the store with the client the image holds, which shows that it answers and takes its credentials.
const STORAGE_READY =
  'MC_HOST_local="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000" mc --config-dir /tmp/.mc ls local';
// How long Postgres may take to answer. AXOFLOW_TEST_DB_WAIT_MS shortens it, for the script's own tests.
const DEFAULT_WAIT_MS = 90_000;
const POLL_MS = 500;

// Environment names the command must not see: the database variables a developer may have set on this machine.
export function scrubbedEnv(env) {
  const out = { ...env };
  for (const name of Object.keys(out)) {
    if (name === "DATABASE_URL" || name.startsWith("PG")) delete out[name];
  }
  return out;
}

// Refuses any Docker endpoint that is not on this machine: a local unix socket, or TCP to a loopback address.
export function isLocalEndpoint(host) {
  if (typeof host !== "string" || host.length === 0) return false;
  if (host.startsWith("unix://")) return true;
  const tcp = /^tcp:\/\/(\[[^\]]+\]|[^:/]+)(:\d+)?\/?$/.exec(host);
  if (!tcp) return false;
  const name = tcp[1].replace(/^\[|\]$/g, "");
  return name === "localhost" || name === "127.0.0.1" || name === "::1";
}

// The Docker endpoint the commands will use: DOCKER_HOST, or else the current context's endpoint.
export function dockerEndpoint(env) {
  if (env.DOCKER_HOST) return env.DOCKER_HOST;
  const context = spawnSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], {
    encoding: "utf8",
    env,
  });
  if (context.error || context.status !== 0) return "";
  return context.stdout.trim();
}

function docker(args, env, options = {}) {
  return spawnSync("docker", args, { encoding: "utf8", env, ...options });
}

// Throws with a message a person can act on. The message names Docker Desktop, the one thing to start or install.
export function checkDocker(env) {
  const probe = docker(["info", "--format", "{{.ServerVersion}}"], env);
  if (probe.error && probe.error.code === "ENOENT") {
    throw new Error("the docker command is not installed: install Docker Desktop, start it, and run the check again");
  }
  if (probe.status !== 0) {
    throw new Error("Docker is not running: start Docker Desktop, then run the check again");
  }
}

// Reads the host port Docker gave the container's Postgres port on 127.0.0.1. It retries for a few seconds, and stops
// retrying at once when an interrupt arrives. If the port still cannot be read, the message carries what Docker printed.
async function publishedPort(name, env, interrupted, containerPort = "5432/tcp", what = "test database") {
  const deadline = Date.now() + 10_000;
  let out = { status: 1, stdout: "", stderr: "" };
  while (Date.now() < deadline && !interrupted()) {
    out = docker(["port", name, containerPort], env);
    const match = /127\.0\.0\.1:(\d+)/.exec(out.stdout ?? "");
    if (out.status === 0 && match) return Number(match[1]);
    await sleep(POLL_MS);
  }
  if (interrupted()) return 0;
  const said = `${out.stdout ?? ""}${out.stderr ?? ""}`.trim().replace(/\s+/g, " ");
  throw new Error(`could not read the port of the ${what}${said ? `: docker port said ${said}` : ""}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The last line of the container's log: what Postgres or initdb said last, which is the reason it did not start.
function lastLogLine(name, env) {
  const logs = docker(["logs", "--tail", "20", name], env);
  return lastLine(`${logs.stdout ?? ""}${logs.stderr ?? ""}`);
}

// Waits until Postgres answers over TCP inside the container. While the image starts, a temporary server answers only
// on the Unix socket, so a TCP answer means the real server is up. The wait says it is happening, and it stops at once
// if the container has stopped, with the container's state and its last log line.
async function waitForPostgres(name, env, interrupted, waitMs) {
  process.stderr.write("waiting for the test database to accept connections\n");
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && !interrupted()) {
    const ready = docker(["exec", name, "pg_isready", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres"], env);
    if (ready.status === 0) return;
    const state = (docker(["inspect", "--format", "{{.State.Status}}", name], env).stdout ?? "").trim();
    if (state === "exited" || state === "dead") {
      const reason = lastLogLine(name, env);
      throw new Error(
        `the test database container stopped (state ${state}) before Postgres answered${reason ? `: ${reason}` : ""}`,
      );
    }
    await sleep(POLL_MS);
  }
  if (interrupted()) return;
  const state = (docker(["inspect", "--format", "{{.State.Status}}", name], env).stdout ?? "").trim();
  const reason = lastLogLine(name, env);
  throw new Error(
    `the test database did not start in time (state ${state || "unknown"})${reason ? `: ${reason}` : ""}`,
  );
}

// Waits until the object store lists its buckets, and stops at once if its container has stopped.
async function waitForStorage(name, env, interrupted, waitMs) {
  const deadline = Date.now() + waitMs;
  let state = "";
  while (Date.now() < deadline && !interrupted()) {
    if (docker(["exec", name, "sh", "-c", STORAGE_READY], env).status === 0) return;
    state = (docker(["inspect", "--format", "{{.State.Status}}", name], env).stdout ?? "").trim();
    if (state === "exited" || state === "dead") break;
    await sleep(POLL_MS);
  }
  if (interrupted()) return;
  const reason = lastLogLine(name, env);
  throw new Error(
    `the test file store did not start (state ${state || "unknown"})${reason ? `: ${reason}` : ""}`,
  );
}

function removeContainer(name, env) {
  // Only the container this run started, by its name. A removal that fails is reported with the command that names
  // this container, never one that would remove every test container (another checkout's gate may be running).
  const removed = docker(["rm", "-f", name], env);
  if (removed.status !== 0) {
    process.stderr.write(
      `could not remove the test container ${name}; remove it with: docker rm -f ${name}\n` +
        `to list leftover test containers: docker ps -a --filter label=${LABEL}\n`,
    );
  }
}

// Exit statuses for an interrupt, as a shell reports them.
const INTERRUPT_STATUS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

// Runs `docker run`, shows its output on this terminal while it runs (the first start downloads the image), and keeps
// the last of its error output for the message if it fails. `onStart` gets the child, so an interrupt can stop it.
function dockerRun(args, env, onStart) {
  return new Promise((resolve) => {
    const child = spawn("docker", args, { env, stdio: ["ignore", "ignore", "pipe"] });
    onStart(child);
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on("error", (error) => resolve({ status: 1, stderr: error.message }));
    child.on("close", (code) => resolve({ status: code ?? 1, stderr }));
  });
}

// The line Docker printed that says what went wrong: the last one that reports an error. Docker's final hint, such as
// "Run 'docker run --help' for more information", says only how to ask for help, so it is passed over.
function lastLine(text) {
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  const failed = lines.filter((line) => /error/i.test(line));
  if (failed.length > 0) return failed[failed.length - 1];
  return lines.length > 0 ? lines[lines.length - 1] : "";
}

export async function main(argv, baseEnv = process.env) {
  const waitMs = Number(baseEnv.AXOFLOW_TEST_DB_WAIT_MS) > 0 ? Number(baseEnv.AXOFLOW_TEST_DB_WAIT_MS) : DEFAULT_WAIT_MS;
  const separator = argv.indexOf("--");
  const command = separator === -1 ? [] : argv.slice(separator + 1);
  if (command.length === 0) {
    throw new Error("usage: node scripts/with-test-db.mjs -- <command> [arguments]");
  }

  const env = { ...baseEnv };
  // The remote check starts the database itself, beside the container the command runs in (ADR-0043). Only a database
  // on this machine's loopback is accepted.
  const external = env.AXOFLOW_EXTERNAL_TEST_DB;
  if (external) {
    if (!/^postgres:\/\/[^/@\s]+@127\.0\.0\.1:\d+\/\w+$/.test(external)) {
      throw new Error("AXOFLOW_EXTERNAL_TEST_DB must be a postgres:// URL with a user, on 127.0.0.1 with a port");
    }
    delete env.AXOFLOW_EXTERNAL_TEST_DB;
    const storage = env.AXOFLOW_EXTERNAL_TEST_STORAGE;
    delete env.AXOFLOW_EXTERNAL_TEST_STORAGE;
    if (storage && !/^http:\/\/\w+:\w+@127\.0\.0\.1:\d+$/.test(storage)) {
      throw new Error("AXOFLOW_EXTERNAL_TEST_STORAGE must be http://key:secret@127.0.0.1:port");
    }
    const storageEnv = storage ? { AXOFLOW_TEST_STORAGE_URL: storage } : {};
    return run(command, scrubbedEnv({ ...env, ...storageEnv, AXOFLOW_TEST_DATABASE_URL: external }), () => {});
  }
  let endpoint = dockerEndpoint(env);
  if (endpoint === "") {
    // No endpoint could be read: Docker is missing or stopped, and that is the message to give.
    checkDocker(env);
    endpoint = dockerEndpoint(env);
  }
  if (!isLocalEndpoint(endpoint)) {
    throw new Error(
      `the Docker endpoint ${JSON.stringify(endpoint)} is not on this machine: the test container is started only on a local Docker`,
    );
  }
  checkDocker(env);

  const name = `axoflow-test-${randomBytes(6).toString("hex")}`;
  const password = randomBytes(24).toString("hex");
  const dockerEnv = { ...env, POSTGRES_PASSWORD: password };
  const storageName = `${name}-minio`;
  const storageKey = `test${randomBytes(6).toString("hex")}`;
  const storageSecret = randomBytes(24).toString("hex");
  const storageDockerEnv = {
    ...env,
    MINIO_ROOT_USER: storageKey,
    MINIO_ROOT_PASSWORD: storageSecret,
    MINIO_BROWSER: "off",
  };
  let storageStarted = false;

  // The handlers are installed before the first container call, so an interrupt at any point, including during the
  // image download, still removes this run's container. An interrupt stops whatever is running: the docker run, or the
  // command. The container is removed afterwards in every case.
  let interrupted = null;
  let running = null;
  const onSignal = (signal) => {
    interrupted ??= signal;
    if (running) running.kill(signal === "SIGINT" ? "SIGINT" : "SIGTERM");
  };
  const interrupts = Object.keys(INTERRUPT_STATUS).map((signal) => [signal, () => onSignal(signal)]);
  for (const [signal, handler] of interrupts) process.on(signal, handler);

  let status = 1;
  try {
    const started = await dockerRun(
      [
        "run",
        "--detach",
        "--name",
        name,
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
      dockerEnv,
      (child) => {
        running = child;
      },
    );
    running = null;
    if (started.status !== 0) {
      const reason = lastLine(started.stderr);
      throw new Error(
        `the test database could not be started${reason ? `: ${reason}` : ""}; check that Docker can run the postgres image`,
      );
    }
    if (interrupted) throw new Error("the run was interrupted");
    await waitForPostgres(name, env, () => interrupted !== null, waitMs);
    if (interrupted) throw new Error("the run was interrupted");
    const port = await publishedPort(name, env, () => interrupted !== null);
    // An interrupt that arrives while the port is read stops the command before it starts.
    if (interrupted) throw new Error("the run was interrupted");
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    storageStarted = true;
    const store = await dockerRun(
      [
        "run",
        "--detach",
        "--name",
        storageName,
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
      storageDockerEnv,
      (child) => {
        running = child;
      },
    );
    running = null;
    if (store.status !== 0) {
      const reason = lastLine(store.stderr);
      throw new Error(
        `the test file store could not be started${reason ? `: ${reason}` : ""}; check that Docker can run the minio image`,
      );
    }
    if (interrupted) throw new Error("the run was interrupted");
    await waitForStorage(storageName, env, () => interrupted !== null, waitMs);
    if (interrupted) throw new Error("the run was interrupted");
    const storagePort = await publishedPort(
      storageName,
      env,
      () => interrupted !== null,
      "9000/tcp",
      "test file store",
    );
    if (interrupted) throw new Error("the run was interrupted");
    const childEnv = scrubbedEnv({
      ...env,
      AXOFLOW_TEST_DATABASE_URL: url,
      AXOFLOW_TEST_STORAGE_URL: `http://${storageKey}:${storageSecret}@127.0.0.1:${storagePort}`,
    });
    status = await run(command, childEnv, (child) => {
      running = child;
    });
    running = null;
  } catch (error) {
    if (!interrupted) process.stderr.write(`${error.message}\n`);
    status = 1;
  } finally {
    for (const [signal, handler] of interrupts) process.off(signal, handler);
    if (storageStarted) removeContainer(storageName, env);
    removeContainer(name, env);
  }
  return interrupted ? INTERRUPT_STATUS[interrupted] : status;
}

function run(command, env, onStart) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { stdio: "inherit", env });
    onStart(child);
    child.on("error", (error) => {
      process.stderr.write(`could not run ${command[0]}: ${error.message}\n`);
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

const invokedDirectly = process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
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
