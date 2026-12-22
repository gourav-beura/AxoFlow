// Runs a command against a throwaway Postgres container. The container has a random name, a random password, the
// label `axoflow-test`, its data in memory only, and a random port on 127.0.0.1. It is removed when the command ends,
// whether it passes, fails or is interrupted. The command gets the address as AXOFLOW_TEST_DATABASE_URL and never
// sees DATABASE_URL or any PG* variable (docs/adr/0033-postgres-adapter-and-stage-rules.md).
//
// Usage: node scripts/with-test-db.mjs -- <command> [arguments]
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Postgres 18.7 on bookworm, pinned by digest. It is the only version the tests are run against.
export const IMAGE =
  "postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0";
export const LABEL = "axoflow-test";
const WAIT_MS = 90_000;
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
function dockerEndpoint(env) {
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
function checkDocker(env) {
  const probe = docker(["info", "--format", "{{.ServerVersion}}"], env);
  if (probe.error && probe.error.code === "ENOENT") {
    throw new Error("the docker command is not installed: install Docker Desktop, start it, and run the check again");
  }
  if (probe.status !== 0) {
    throw new Error("Docker is not running: start Docker Desktop, then run the check again");
  }
}

// Reads the host port Docker gave the container's Postgres port on 127.0.0.1.
function publishedPort(name, env) {
  const out = docker(["port", name, "5432/tcp"], env);
  const match = /127\.0\.0\.1:(\d+)/.exec(out.stdout ?? "");
  if (out.status !== 0 || !match) throw new Error("could not read the port of the test database");
  return Number(match[1]);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Waits until Postgres answers over TCP inside the container. While the image starts, a temporary server answers only
// on the Unix socket, so a TCP answer means the real server is up.
async function waitForPostgres(name, env) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const ready = docker(["exec", name, "pg_isready", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres"], env);
    if (ready.status === 0) return;
    await sleep(POLL_MS);
  }
  throw new Error("the test database did not start in time");
}

function removeContainer(name, env) {
  // Only the container this run started, by its name. A removal that fails is reported, not hidden.
  const removed = docker(["rm", "-f", name], env);
  if (removed.status !== 0) {
    process.stderr.write(`could not remove the test container ${name}; remove it with: docker rm -f $(docker ps -aq --filter label=${LABEL})\n`);
  }
}

export async function main(argv, baseEnv = process.env) {
  const separator = argv.indexOf("--");
  const command = separator === -1 ? [] : argv.slice(separator + 1);
  if (command.length === 0) {
    throw new Error("usage: node scripts/with-test-db.mjs -- <command> [arguments]");
  }

  const env = { ...baseEnv };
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
  const started = docker(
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
  );
  if (started.status !== 0) {
    removeContainer(name, env);
    throw new Error("the test database could not be started; check that Docker can run the postgres image");
  }

  let status = 1;
  let child = null;
  const stop = () => removeContainer(name, env);
  // An interrupt goes to the command, which ends, and then the container is removed. Before the command starts, the
  // interrupt removes the container and stops the script.
  const onSignal = (signal) => {
    if (child) {
      child.kill(signal);
      return;
    }
    stop();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  const interrupts = { SIGINT: () => onSignal("SIGINT"), SIGTERM: () => onSignal("SIGTERM") };
  process.on("SIGINT", interrupts.SIGINT);
  process.on("SIGTERM", interrupts.SIGTERM);

  try {
    await waitForPostgres(name, env);
    const port = publishedPort(name, env);
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    const childEnv = scrubbedEnv({ ...env, AXOFLOW_TEST_DATABASE_URL: url });
    status = await run(command, childEnv, (started) => {
      child = started;
    });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    status = 1;
  } finally {
    process.off("SIGINT", interrupts.SIGINT);
    process.off("SIGTERM", interrupts.SIGTERM);
    stop();
  }
  return status;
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
