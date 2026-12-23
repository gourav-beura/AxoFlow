// The slow container checks for the dev backend: `npm run check:deploy`. It builds the image, runs the installed scripts
// (setup, deploy, backup, restore) against throwaway containers, a throwaway volume and a temporary folder, and removes
// every one of them at the end, also when it is interrupted. It never touches the real folder, ports, volume, containers,
// crontab or Tailscale: the scripts take their names, ports and root folder from the variables this check sets, and
// Tailscale is a stub that records its calls. The backend runs in the database container's network, because Docker
// Desktop's host networking is not the server's (docs/adr/0040-backend-on-cephi-server.md).
//
// Each container, volume, network and image has a random name made here, and the check refuses a Docker endpoint that is
// not on this machine.
import { spawnSync } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDocker, dockerEndpoint, isLocalEndpoint } from "./with-test-db.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const deployDir = path.join(repo, "deploy");
const SCRIPTS = ["backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-env.sh", "backend.compose.yml"];

const state = { cleanups: [], images: [], backendPort: 0 };
let failures = 0;

function say(line) {
  process.stdout.write(`${line}\n`);
}

function check(condition, message, detail = "") {
  if (condition) {
    say(`ok: ${message}`);
  } else {
    failures += 1;
    say(`FAIL: ${message}`);
    if (detail) say(detail.split("\n").slice(-12).map((line) => `    ${line}`).join("\n"));
  }
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
}

function docker(args, options = {}) {
  return run("docker", args, options);
}

function randomHex(bytes) {
  return randomBytes(bytes).toString("hex");
}

// A free port on loopback, read from the system and released for the script to take.
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function tokenOf(backendEnv) {
  return readFileSync(backendEnv, "utf8").match(/^AXOFLOW_TOOLS_TOKEN=(.*)$/m)?.[1] ?? "";
}

// One JSON-RPC call from inside the backend container. The token goes through stdin, never through arguments.
function mcp(container, token, body, port) {
  const config = `header = "Authorization: Bearer ${token}"\n`;
  const result = docker(
    [
      "exec",
      "-i",
      container,
      "curl",
      "-sS",
      "--max-time",
      "10",
      "--config",
      "-",
      "-H",
      "Host: cephilab.tail6bc98a.ts.net:8444",
      "-H",
      "Content-Type: application/json",
      "-H",
      "Accept: application/json, text/event-stream",
      "--data",
      JSON.stringify(body),
      `http://127.0.0.1:${port}/mcp`,
    ],
    { input: config },
  );
  if (result.status !== 0) return { status: result.status, body: null, error: result.stderr };
  return { status: 0, body: JSON.parse(result.stdout) };
}

function toolCall(container, token, name, args) {
  const reply = mcp(
    container,
    token,
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name, arguments: args },
    },
    state.backendPort,
  );
  return reply.body?.result?.structuredContent ?? null;
}

function totalJobs(container, token) {
  const board = toolCall(container, token, "board", { queue: "prepare" });
  return (board?.stages ?? []).reduce((sum, stage) => sum + stage.count, 0);
}

async function main() {
  const endpoint = dockerEndpoint(process.env);
  if (!isLocalEndpoint(endpoint)) {
    throw new Error(`the Docker endpoint ${JSON.stringify(endpoint)} is not on this machine: the deploy check runs only on a local Docker`);
  }
  checkDocker(process.env);

  const id = randomHex(4);
  const names = {
    project: `axoflow-test-deploy-${id}`,
    db: `axoflow-test-deploy-${id}-db`,
    backend: `axoflow-test-deploy-${id}-backend`,
    volume: `axoflow-test-deploy-${id}-vol`,
    repo: `axoflow-test-backend-${id}`,
  };
  const root = mkdtempSync(path.join(os.tmpdir(), "axoflow deploy check "));
  state.cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  state.cleanups.push(() => {
    for (const name of [names.backend, names.db]) docker(["rm", "-f", name]);
    docker(["volume", "rm", "-f", names.volume]);
    docker(["network", "rm", `${names.project}_default`]);
    for (const tag of [...state.images]) docker(["image", "rm", "-f", tag]);
  });

  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const tailscaleLog = path.join(root, "tailscale.log");
  writeFileSync(
    path.join(bin, "tailscale"),
    `#!/usr/bin/env bash\necho "$@" >>"${tailscaleLog}"\nexit 0\n`,
  );
  chmodSync(path.join(bin, "tailscale"), 0o755);
  const cronFile = path.join(root, "crontab.txt");
  writeFileSync(cronFile, "");

  const dbPort = await freePort();
  const backendPort = await freePort();
  const commit = randomHex(20);
  const badCommit = randomHex(20);
  state.backendPort = backendPort;
  const env = {
    ...process.env,
    AXOFLOW_ROOT: root,
    AXOFLOW_PROJECT: names.project,
    AXOFLOW_DB_CONTAINER: names.db,
    AXOFLOW_BACKEND_CONTAINER: names.backend,
    AXOFLOW_DB_VOLUME: names.volume,
    AXOFLOW_IMAGE_REPO: names.repo,
    AXOFLOW_DB_PORT: String(dbPort),
    AXOFLOW_BACKEND_PORT: String(backendPort),
    AXOFLOW_DB_CONNECT_PORT: "5432",
    AXOFLOW_BACKEND_NETWORK_MODE: `container:${names.db}`,
    AXOFLOW_MACHINE: "x86_64",
    AXOFLOW_TAILSCALE: path.join(bin, "tailscale"),
    AXOFLOW_CRON_FILE: cronFile,
    AXOFLOW_PROBE_SECONDS: "60",
  };
  delete env.DATABASE_URL;
  for (const name of Object.keys(env)) {
    if (name.startsWith("PG")) delete env[name];
  }
  const installed = path.join(root, "dev", "backend");

  // ---- the image ----------------------------------------------------------------------------------------------
  say("building the image (the first build compiles the workspace and can take several minutes)");
  const tag = `${names.repo}:${commit}`;
  state.images.push(tag);
  const built = docker(
    [
      "build",
      "--label",
      "axoflow-test=1",
      "--build-arg",
      `COMMIT=${commit}`,
      "--file",
      path.join(deployDir, "backend.Dockerfile"),
      "--tag",
      tag,
      repo,
    ],
    { stdio: "inherit" },
  );
  check(built.status === 0, "the image builds from deploy/backend.Dockerfile");
  if (built.status !== 0) throw new Error("the image did not build");

  const inspect = docker(["image", "inspect", tag, "--format", "{{.Config.User}}|{{index .Config.Labels \"org.opencontainers.image.revision\"}}|{{json .Config.Env}}"]);
  const [user, revision, imageEnv] = inspect.stdout.trim().split("|");
  check(user !== "" && user !== "root" && user !== "0", `the image runs as a non-root user (${user})`);
  check(revision === commit, "the image carries the commit in its revision label");
  const history = docker(["history", "--no-trunc", "--format", "{{.CreatedBy}}", tag]).stdout;

  // ---- setup, with a stub for Tailscale ---------------------------------------------------------------------------
  const setupEnv = { ...env };
  const plan = run("bash", [path.join(deployDir, "backend-setup.sh"), "dev"], { env: setupEnv });
  check(plan.status === 0 && /Nothing was changed/.test(plan.stdout), "setup without --apply prints its plan and exits 0");
  check(!existsSync(path.join(installed, "backend.env")), "setup without --apply writes no secret");

  const applied = run("bash", [path.join(deployDir, "backend-setup.sh"), "dev", "--apply"], { env: setupEnv });
  check(applied.status === 0, `setup --apply succeeds (${applied.stderr.trim()})`);
  check(!applied.stdout.includes("AXOFLOW_TOOLS_TOKEN=") && !applied.stdout.includes("POSTGRES_PASSWORD="), "setup prints no secret");
  const backendEnvPath = path.join(installed, "backend.env");
  const token = tokenOf(backendEnvPath);
  const dbPassword = readFileSync(path.join(installed, "db.env"), "utf8").match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1] ?? "";
  check(token.length >= 32 && dbPassword.length >= 16, "setup generates a token and a database password");
  check(!history.includes(token) && !imageEnv.includes(token) && !history.includes(dbPassword), "the image's settings and history hold no token or password");
  const tailscaleCalls = existsSync(tailscaleLog) ? readFileSync(tailscaleLog, "utf8") : "";
  check(tailscaleCalls.includes(`serve --bg --https=8444 http://127.0.0.1:${backendPort}`), "setup asks Tailscale for HTTPS 8444 only");
  check(!/443/.test(tailscaleCalls), "setup never touches the :443 Serve entry");
  const cronAfterOne = readFileSync(cronFile, "utf8");

  const again = run("bash", [path.join(deployDir, "backend-setup.sh"), "dev", "--apply"], { env: setupEnv });
  check(again.status === 0, "a second --apply succeeds");
  check(tokenOf(backendEnvPath) === token, "a second --apply keeps the token");
  check(readFileSync(cronFile, "utf8") === cronAfterOne, "a second --apply adds no second cron entry");

  // ---- what CI sends for each deploy: the image archive and the manifest of the scripts --------------------------
  const incoming = path.join(installed, "incoming");
  const manifest = SCRIPTS.map((name) => `${sha256(path.join(deployDir, name))}  ${name}\n`).join("");
  const deployScript = path.join(installed, "backend-deploy.sh");
  const deploy = (commitToDeploy) => {
    const archive = path.join(incoming, "image.tar.gz");
    const saved = run("bash", ["-c", `docker save "$0" | gzip -1 >"$1"`, `${names.repo}:${commitToDeploy}`, archive]);
    if (saved.status !== 0) throw new Error(`the image for ${commitToDeploy} could not be saved: ${saved.stderr}`);
    writeFileSync(path.join(incoming, "scripts.sha256"), manifest);
    return run("bash", [deployScript, "dev", commitToDeploy], { env: setupEnv, encoding: "utf8" });
  };

  // ---- first deploy --------------------------------------------------------------------------------------------
  say("first deploy");
  const first = deploy(commit);
  check(first.status === 0, `the first deploy succeeds (${first.stderr.trim().split("\n").slice(-2).join(" | ")})`);
  check(!`${first.stdout}${first.stderr}`.includes(token), "the deploy's output holds no token");
  const backendInspect = docker(["inspect", "--format", "{{.State.Running}}|{{index .Config.Labels \"org.opencontainers.image.revision\"}}", names.backend]);
  check(backendInspect.stdout.trim() === `true|${commit}`, "the running backend carries the commit");
  const tools = mcp(names.backend, token, { jsonrpc: "2.0", id: 2, method: "tools/list" }, backendPort);
  const toolNames = (tools.body?.result?.tools ?? []).map((tool) => tool.name).sort();
  check(JSON.stringify(toolNames) === JSON.stringify(["board", "step"]), "tools/list returns exactly board and step", JSON.stringify(tools));
  const unauthorized = docker(
    ["exec", names.backend, "curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "-H", "Host: cephilab.tail6bc98a.ts.net:8444", "-H", "Content-Type: application/json", "--data", "{}", `http://127.0.0.1:${backendPort}/mcp`],
  );
  check(unauthorized.stdout.trim() === "401", "without the token the endpoint answers 401");

  // ---- a job moves one stage, and survives a container removal ----------------------------------------------------
  const added = docker([
    "exec",
    names.backend,
    "axoflow-backend",
    "add",
    "--platform",
    "greenhouse",
    "--company",
    "Acme",
    "--title",
    "Engineer",
    "--url",
    "https://example.com/jobs/1",
  ]);
  check(added.status === 0, "axoflow-backend add stores a job in the container");
  const stepped = toolCall(names.backend, token, "step", { queue: "prepare" });
  check(stepped?.result === "moved", `step moves one job (${stepped?.result ?? "no answer"})`);
  check(totalJobs(names.backend, token) === 1, "the board counts the job");

  say("nightly backup");
  const backup = run("bash", [path.join(installed, "backend-backup.sh"), "dev", "nightly"], { env: setupEnv });
  check(backup.status === 0, `a nightly backup is written (${backup.stderr.trim()})`);
  const backupFile = backup.stdout.match(/backup written: (.*)$/m)?.[1]?.trim() ?? "";
  check(backupFile !== "" && existsSync(backupFile), "the backup file exists under its final name");
  check(backupFile !== "" && (statSync(backupFile).mode & 0o777) === 0o600, "the backup is mode 600");

  // ---- a second job after the backup, then a restore brings the earlier state back ---------------------------------
  docker(["exec", names.backend, "axoflow-backend", "add", "--platform", "greenhouse", "--company", "Beta", "--title", "Lead", "--url", "https://example.com/jobs/2"]);
  check(totalJobs(names.backend, token) === 2, "a second job is added after the backup");

  say("restore");
  const restored = run("bash", [path.join(installed, "backend-restore.sh"), "dev", backupFile], { env: setupEnv });
  check(restored.status === 0, `the restore succeeds (${restored.stderr.trim().split("\n").slice(-1)[0]})`);
  check(totalJobs(names.backend, token) === 1, "after the restore the database holds the earlier state", `${restored.stdout}${restored.stderr}`);
  const badRestore = run("bash", [path.join(installed, "backend-restore.sh"), "dev", path.join(root, "missing.dump")], { env: setupEnv });
  check(badRestore.status !== 0 && totalJobs(names.backend, token) === 1, "a missing file is refused and the data stays");

  // ---- a container removal, then a deploy again keeps the data ------------------------------------------------------
  docker(["rm", "-f", names.backend, names.db]);
  const againDeploy = deploy(commit);
  check(againDeploy.status === 0, "the same commit deploys again after both containers are removed", `${againDeploy.stdout}${againDeploy.stderr}`);
  check(totalJobs(names.backend, token) === 1, "the job is still there after the containers were removed and deployed again");

  // ---- failed backup: the running version is untouched ----------------------------------------------------------
  say("failures");
  const backups = path.join(installed, "backups");
  chmodSync(backups, 0o500);
  const badBackup = deploy(commit);
  chmodSync(backups, 0o700);
  check(badBackup.status !== 0 && /the running version is untouched/.test(badBackup.stderr), "a failed backup stops the deploy and says the running version is untouched", `${badBackup.stdout}${badBackup.stderr}`);

  // ---- a changed installed script is refused before anything loads ---------------------------------------------
  writeFileSync(path.join(installed, "backend-backup.sh"), "#!/usr/bin/env bash\nexit 0\n");
  const drift = deploy(commit);
  check(drift.status !== 0 && /backend-setup.sh dev --apply/.test(drift.stderr), "installed scripts that differ from the commit's copies stop the deploy", `${drift.stdout}${drift.stderr}`);
  copyFileSync(path.join(deployDir, "backend-backup.sh"), path.join(installed, "backend-backup.sh"));
  chmodSync(path.join(installed, "backend-backup.sh"), 0o755);

  // ---- a new image that does not start: the previous version is started again ----------------------------------
  const badTag = `${names.repo}:${badCommit}`;
  state.images.push(badTag);
  writeFileSync(
    path.join(root, "Dockerfile.broken"),
    `FROM ${tag}\nLABEL org.opencontainers.image.revision="${badCommit}"\nENTRYPOINT ["/bin/false"]\n`,
  );
  const badBuild = docker(["build", "--label", "axoflow-test=1", "--file", path.join(root, "Dockerfile.broken"), "--tag", badTag, root]);
  check(badBuild.status === 0, "a broken test image is built on top of the good one");
  const rolledBack = deploy(badCommit);
  check(rolledBack.status !== 0, "a new version that does not answer fails the deploy");
  check(/previous version \(\w+\) is running again and answers/.test(rolledBack.stdout), "the previous version is started again and checked");
  check(/the database was NOT restored/.test(rolledBack.stderr), "the output says the database was not restored");
  check(readFileSync(path.join(installed, "current-commit"), "utf8").trim() === commit, "the recorded version is still the good commit");
  check(totalJobs(names.backend, token) === 1, "the data is still there after the rollback");

  // ---- the prod environment is refused -----------------------------------------------------------------------------
  const prod = run("bash", [path.join(deployDir, "backend-setup.sh"), "prod"], { env: setupEnv });
  check(prod.status !== 0 && /prod is not set up yet/.test(prod.stderr), "prod is refused with a message that it is not set up yet");
  check(!existsSync(path.join(root, "prod")), "nothing for prod is created");
}

const cleanupAll = () => {
  for (const cleanup of state.cleanups.reverse()) {
    try {
      cleanup();
    } catch (error) {
      say(`cleanup: ${error.message}`);
    }
  }
};

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    cleanupAll();
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}

main()
  .catch((error) => {
    failures += 1;
    say(`FAIL: ${error.message}`);
  })
  .finally(() => {
    cleanupAll();
    if (failures > 0) {
      say(`${failures} deploy check(s) failed`);
      process.exitCode = 1;
    } else {
      say("deploy checks passed");
    }
  });
