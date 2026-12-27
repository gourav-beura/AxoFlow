// The slow container checks: `npm run check:deploy`. First it loads deploy/forgejo-locations.conf into a throwaway nginx
// and follows none of its /job-dev redirects (docs/adr/0050-job-dev-redirects-to-the-dev-app.md). Then, for the dev
// backend, it builds the image, runs the installed scripts
// (setup, deploy, backup, restore) against throwaway containers, a throwaway volume and a temporary folder, and removes
// every one of them at the end, also when it is interrupted. It never touches the real folder, ports, volume, containers,
// crontab or Tailscale: the scripts take their names, ports and root folder from the variables this check sets, and
// Tailscale and crontab are stubs that record their calls. The backend runs in the database container's network, because
// Docker Desktop's host networking is not the server's (docs/adr/0040-backend-on-cephi-server.md).
//
// The worker (docs/adr/0062-live-filling.md) is built and started by the deploy. The check reads its limits, starts five
// browsers in it, and tries its network with and without deploy/worker-firewall.sh. The firewall is applied on the Docker
// host under a bridge and a chain with random names, from a privileged container, and is removed at the end.
//
// Each container, volume, network and image has a random name made here, and carries the label axoflow-test=1 where
// Docker allows one. The check refuses a Docker endpoint that is not on this machine. Commands run asynchronously, so an
// interrupt is seen while a command is running, and the cleanup then runs with synchronous calls before the exit.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDocker, dockerEndpoint, isLocalEndpoint } from "./with-test-db.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const deployDir = path.join(repo, "deploy");
const SCRIPTS = ["backend-deploy.sh", "backend-backup.sh", "backend-restore.sh", "backend-env.sh", "backend.compose.yml"];
const LABEL = "axoflow-test=1";

const state = { cleanups: [], images: [], backendPort: 0, cleaning: false };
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

// Runs a command and resolves with its status and output. `input` goes to its stdin; `inherit` shows its output.
function run(command, args, options = {}) {
  return new Promise((resolve) => {
    const inherit = options.stdio === "inherit";
    const child = spawn(command, args, {
      env: options.env ?? process.env,
      cwd: options.cwd,
      stdio: [options.input === undefined ? "ignore" : "pipe", inherit ? "inherit" : "pipe", inherit ? "inherit" : "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => resolve({ status: 1, stdout, stderr: error.message }));
    child.on("close", (code) => resolve({ status: code ?? 1, stdout, stderr }));
    if (options.input !== undefined) child.stdin.end(options.input);
  });
}

// The same as run, for the cleanup: it finishes before the process exits, so nothing is left behind.
function runSync(command, args, options = {}) {
  return spawnSync(command, args, { encoding: "utf8", ...options });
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
async function mcp(container, token, body, port) {
  const config = `header = "Authorization: Bearer ${token}"\n`;
  const result = await docker(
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
  try {
    return { status: 0, body: JSON.parse(result.stdout) };
  } catch {
    return { status: 0, body: null, error: result.stdout };
  }
}

async function toolCall(container, token, name, args) {
  const reply = await mcp(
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

async function totalJobs(container, token) {
  const board = await toolCall(container, token, "board", { queue: "prepare" });
  return (board?.stages ?? []).reduce((sum, stage) => sum + stage.count, 0);
}

// True when the named backend container runs the commit and answers tools/list with exactly board and step.
async function answers(container, token, commit) {
  const running = await docker(["inspect", "--format", '{{.State.Running}}|{{index .Config.Labels "org.opencontainers.image.revision"}}', container]);
  if (running.stdout.trim() !== `true|${commit}`) return false;
  const tools = await mcp(container, token, { jsonrpc: "2.0", id: 2, method: "tools/list" }, state.backendPort);
  const names = (tools.body?.result?.tools ?? []).map((tool) => tool.name).sort();
  return JSON.stringify(names) === JSON.stringify(["board", "step"]);
}

// The dashboard, from inside the container: one path (/api/jobs by default) with the tailnet host name, and the login
// (when given) through standard input, never an argument. Returns the status, the content type and the body.
async function dashboardGet(container, login, port, route = "/api/jobs") {
  const config = `header = "Host: cephilab.tail6bc98a.ts.net:8446"\n${login ? `header = "Tailscale-User-Login: ${login}"\n` : ""}`;
  const result = await docker(
    ["exec", "-i", container, "curl", "-sS", "--max-time", "10", "--config", "-", "-w", "\n%{http_code} %{content_type}", `http://127.0.0.1:${port}${route}`],
    { input: config },
  );
  const at = result.stdout.lastIndexOf("\n");
  const [status, ...type] = result.stdout.slice(at + 1).split(" ");
  return { status: Number(status), type: type.join(" "), body: result.stdout.slice(0, Math.max(at, 0)) };
}

// The /job-dev redirects, in a real nginx. The wrapper gives the file what Forgejo's nginx has around it: a server
// block and $fwd_proto. axoflow-prod is named so that nginx can load; the dev site's container is not.
const NGINX_IMAGE = "nginx:1.27-alpine";
const DEV_APP = "https://cephilab.tail6bc98a.ts.net:8446";
const REDIRECTS = [
  ["/job-dev", "/"],
  ["/job-dev/", "/"],
  ["/job-dev/jobs/12", "/jobs/12"],
  ["/job-dev/?hidden=1", "/?hidden=1"],
  ["/job-dev?hidden=1", "/?hidden=1"],
  ["/job-dev/jobs/12?x=1", "/jobs/12?x=1"],
  // Encoded stays encoded, and the host stays the same.
  ["/job-dev/jobs/a%0D%0AX-Planted:%201", "/jobs/a%0D%0AX-Planted:%201"],
  ["/job-dev/jobs/a%3Fb%23c", "/jobs/a%3Fb%23c"],
  ["/job-dev/%2F%2Fother.example", "/%2F%2Fother.example"],
  ["/job-dev//other.example/x", "//other.example/x"],
  ["/job-dev/@other.example", "/@other.example"],
];

// One GET with the path sent as written. A redirect is not followed.
function answerOf(port, route) {
  return new Promise((resolve) => {
    const request = http.request({ host: "127.0.0.1", port, path: route, agent: false, timeout: 5000 }, (response) => {
      response.resume();
      resolve({ status: response.statusCode, headers: response.headers });
    });
    request.on("timeout", () => request.destroy(new Error("timed out")));
    request.on("error", (error) => resolve({ status: 0, headers: {}, error: error.message }));
    request.end();
  });
}

async function checkRedirects() {
  say("the /job-dev redirects in nginx");
  const name = `axoflow-test-deploy-${randomHex(4)}-nginx`;
  const dir = mkdtempSync(path.join(os.tmpdir(), "axoflow nginx check "));
  state.cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  state.cleanups.push(() => runSync("docker", ["rm", "-f", name]));
  const snippet = readFileSync(path.join(deployDir, "forgejo-locations.conf"), "utf8");
  check(!snippet.includes("axoflow-dev"), "forgejo-locations.conf no longer names axoflow-dev");
  const conf = path.join(dir, "default.conf");
  writeFileSync(conf, `map $http_x_forwarded_proto $fwd_proto {\n    default $http_x_forwarded_proto;\n    "" $scheme;\n}\nserver {\n    listen 80;\n${snippet}}\n`);
  const started = await docker(["run", "-d", "--label", LABEL, "--name", name, "--add-host", "axoflow-prod:127.0.0.1", "--publish", "127.0.0.1::80", "--volume", `${conf}:/etc/nginx/conf.d/default.conf:ro`, NGINX_IMAGE]);
  check(started.status === 0, "a throwaway nginx starts", started.stderr);
  if (started.status !== 0) return;
  const port = Number((await docker(["port", name, "80/tcp"])).stdout.trim().split("\n")[0]?.split(":").pop());
  let ready = false;
  for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
    ready = (await answerOf(port, "/job-dev")).status !== 0;
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const tested = await docker(["exec", name, "nginx", "-t"]);
  check(ready && tested.status === 0, "nginx loads forgejo-locations.conf", `${tested.stderr}${(await docker(["logs", name])).stderr}`);
  for (const [route, target] of REDIRECTS) {
    const answer = await answerOf(port, route);
    const wanted = `${DEV_APP}${target}`;
    check(
      answer.status === 302 && answer.headers.location === wanted && answer.headers["x-planted"] === undefined,
      `${route} is a 302 to ${wanted}`,
      `${answer.status} ${answer.headers.location ?? answer.error ?? ""}`,
    );
  }
  await docker(["rm", "-f", name]);
}

// What the trial build plants in the admitted folders: each of these must stay out of the image's build context.
const PLANTED = [
  ".env",
  "packages/db/.env",
  "apps/backend/.env",
  "packages/db/private/resume.txt",
  ".cephi/jobs/secret.txt",
  "packages/db/.git/config",
  "apps/backend/node_modules/planted.js",
  "packages/db/target/planted",
];

// Makes a copy of the checkout for the trial build and plants the files above in it. Only files Git does not ignore are
// copied, never a link and never a personal folder, so no real secret reaches the temporary folder and no planted write
// goes through a link into the checkout. Returns the planted paths.
export function makeTrialContext(source, context) {
  const listed = spawnSync("git", ["-C", source, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (listed.status !== 0) throw new Error(`the checkout's files could not be listed: ${listed.stderr}`);
  mkdirSync(context, { recursive: true });
  for (const file of listed.stdout.split("\0").filter(Boolean)) {
    if (/(^|\/)(private|\.cephi)\/|(^|\/)\.env$/.test(file)) continue;
    const from = path.join(source, file);
    if (!lstatSync(from, { throwIfNoEntry: false })?.isFile()) continue;
    mkdirSync(path.dirname(path.join(context, file)), { recursive: true });
    copyFileSync(from, path.join(context, file));
  }
  for (const planted of PLANTED) {
    mkdirSync(path.dirname(path.join(context, planted)), { recursive: true });
    writeFileSync(path.join(context, planted), "planted secret\n");
  }
  return PLANTED;
}

async function main() {
  const endpoint = dockerEndpoint(process.env);
  if (!isLocalEndpoint(endpoint)) {
    throw new Error(`the Docker endpoint ${JSON.stringify(endpoint)} is not on this machine: the deploy check runs only on a local Docker`);
  }
  checkDocker(process.env);

  await checkRedirects();

  const id = randomHex(4);
  const names = {
    project: `axoflow-test-deploy-${id}`,
    db: `axoflow-test-deploy-${id}-db`,
    backend: `axoflow-test-deploy-${id}-backend`,
    volume: `axoflow-test-deploy-${id}-vol`,
    minio: `axoflow-test-deploy-${id}-minio`,
    minioVolume: `axoflow-test-deploy-${id}-minio-vol`,
    repo: `axoflow-test-backend-${id}`,
    worker: `axoflow-test-deploy-${id}-worker`,
    workerRepo: `axoflow-test-worker-${id}`,
    workerNetwork: `axoflow-test-deploy-${id}-worker-net`,
    // A bridge name is at most 15 characters.
    workerBridge: `axt${id}`.slice(0, 15),
  };
  const root = mkdtempSync(path.join(os.tmpdir(), "axoflow deploy check "));
  state.cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  state.cleanups.push(() => {
    for (const name of [names.backend, names.db, names.minio, names.worker]) runSync("docker", ["rm", "-f", name]);
    for (const name of [names.volume, names.minioVolume]) runSync("docker", ["volume", "rm", "-f", name]);
    runSync("docker", ["network", "rm", `${names.project}_default`]);
    runSync("docker", ["network", "rm", names.workerNetwork]);
    for (const tag of [...state.images]) runSync("docker", ["image", "rm", "-f", tag]);
  });

  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const tailscaleLog = path.join(root, "tailscale.log");
  writeFileSync(path.join(bin, "tailscale"), `#!/usr/bin/env bash\necho "$@" >>"${tailscaleLog}"\n[[ "$*" == "serve status --json" ]] && echo "{}"\n[[ "$*" == "ip -4" ]] && echo 100.64.0.1\nexit 0\n`);
  chmodSync(path.join(bin, "tailscale"), 0o755);
  const cronFile = path.join(root, "crontab.txt");
  writeFileSync(cronFile, "");

  const dbPort = await freePort();
  const backendPort = await freePort();
  const dashboardPort = await freePort();
  const storePort = await freePort();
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
    AXOFLOW_DASHBOARD_PORT: String(dashboardPort),
    AXOFLOW_DB_CONNECT_PORT: "5432",
    AXOFLOW_MINIO_CONTAINER: names.minio,
    AXOFLOW_MINIO_VOLUME: names.minioVolume,
    AXOFLOW_MINIO_PORT: String(storePort),
    // The backend shares the database's network, where the store answers by its service name.
    AXOFLOW_STORAGE_CONNECT: "http://minio:9000",
    AXOFLOW_BACKEND_NETWORK_MODE: `container:${names.db}`,
    AXOFLOW_MACHINE: "x86_64",
    AXOFLOW_TAILSCALE: path.join(bin, "tailscale"),
    AXOFLOW_CRON_FILE: cronFile,
    AXOFLOW_PROBE_SECONDS: "60",
    AXOFLOW_WORKER_REPO: names.workerRepo,
    AXOFLOW_WORKER_CONTAINER: names.worker,
    AXOFLOW_WORKER_NETWORK: names.workerNetwork,
    AXOFLOW_WORKER_BRIDGE: names.workerBridge,
    AXOFLOW_WORKER_PORT: String(await freePort()),
    // A test machine may have fewer processors than the server.
    AXOFLOW_WORKER_CPUS: String(Math.min(2, os.availableParallelism())),
    AXOFLOW_SYSTEMCTL: path.join(root, "no-systemctl"),
  };
  delete env.DATABASE_URL;
  for (const name of Object.keys(env)) {
    if (name.startsWith("PG")) delete env[name];
  }
  const installed = path.join(root, "dev", "backend");
  const repoTag = (sha) => `${names.repo}:${sha}`;

  // ---- the image ------------------------------------------------------------------------------------------------
  say("building the image (the first build compiles the workspace and can take several minutes)");
  const tag = repoTag(commit);
  state.images.push(tag);
  const built = await docker(
    ["build", "--label", LABEL, "--build-arg", `COMMIT=${commit}`, "--file", path.join(deployDir, "backend.Dockerfile"), "--tag", tag, repo],
    { stdio: "inherit" },
  );
  check(built.status === 0, "the image builds from deploy/backend.Dockerfile");
  if (built.status !== 0) throw new Error("the image did not build");

  const inspect = await docker(["image", "inspect", tag, "--format", '{{.Config.User}}|{{index .Config.Labels "org.opencontainers.image.revision"}}|{{json .Config.Env}}']);
  const [user, revision, imageEnv] = inspect.stdout.trim().split("|");
  check(user !== "" && user !== "root" && user !== "0", `the image runs as a non-root user (${user})`);
  check(revision === commit, "the image carries the commit in its revision label");
  const history = (await docker(["history", "--no-trunc", "--format", "{{.CreatedBy}}", tag])).stdout;

  const bundle = await docker(["run", "--rm", "--label", LABEL, "--entrypoint", "test", tag, "-s", "/etc/ssl/certs/ca-certificates.crt"]);
  check(bundle.status === 0, "the image holds a CA certificate bundle", bundle.stderr);

  const workerTag = `${names.workerRepo}:${commit}`;
  state.images.push(workerTag);
  const workerBuilt = await docker(
    ["build", "--label", LABEL, "--build-arg", `COMMIT=${commit}`, "--file", path.join(deployDir, "worker.Dockerfile"), "--tag", workerTag, repo],
    { stdio: "inherit" },
  );
  check(workerBuilt.status === 0, "the worker image builds from deploy/worker.Dockerfile");
  if (workerBuilt.status !== 0) throw new Error("the worker image did not build");

  // ---- what goes into the build: a trial context with secrets planted in the admitted folders ----------------------
  say("checking the build context");
  const context = path.join(root, "context");
  const planted = makeTrialContext(repo, context);
  const contextDockerfile = path.join(root, "Dockerfile.context");
  writeFileSync(contextDockerfile, "FROM scratch\nCOPY . /ctx/\nCMD [\"/none\"]\n");
  const contextTag = `${names.repo}-context:${commit.slice(0, 12)}`;
  state.images.push(contextTag);
  const contextBuild = await docker(["build", "--label", LABEL, "--file", contextDockerfile, "--tag", contextTag, context]);
  check(contextBuild.status === 0, "a trial image of the build context builds", contextBuild.stderr);
  const contextName = `${names.project}-context`;
  const created = await docker(["create", "--label", LABEL, "--name", contextName, contextTag]);
  state.cleanups.push(() => runSync("docker", ["rm", "-f", contextName]));
  const listing = await run("bash", ["-c", 'docker export "$0" | tar -tf -', contextName]);
  const entries = listing.stdout.split("\n");
  check(created.status === 0 && entries.some((entry) => entry === "ctx/Cargo.toml"), "the trial image holds the workspace files", listing.stderr);
  check(entries.some((entry) => entry === "ctx/packages/resume/Cargo.toml"), "the trial image holds the résumé adapter");
  check(entries.some((entry) => entry === "ctx/packages/worker-client/Cargo.toml") && entries.some((entry) => entry === "ctx/apps/worker/src/main.ts"), "the trial image holds the worker and its client");
  for (const secret of planted) {
    check(!entries.some((entry) => entry === `ctx/${secret}`), `${secret} does not enter the build`);
  }
  check(!entries.some((entry) => /^ctx\/(.*\/)?(\.git|node_modules|target)\//.test(entry)), "no .git, node_modules or target folder enters the build");

  // ---- setup, with stubs for Tailscale and the crontab ---------------------------------------------------------
  const setupEnv = { ...env };
  const plan = await run("bash", [path.join(deployDir, "backend-setup.sh"), "dev"], { env: setupEnv });
  check(plan.status === 0 && /Nothing was changed/.test(plan.stdout), "setup without --apply prints its plan and exits 0");
  check(!existsSync(path.join(installed, "backend.env")), "setup without --apply writes no secret");

  // The dashboard's login is typed on standard input, as an operator does. It is in backend.env and no output.
  const login = "check@example.com";
  const applied = await run("bash", [path.join(deployDir, "backend-setup.sh"), "dev", "--apply"], { env: setupEnv, input: `${login}\n` });
  check(applied.status === 0, `setup --apply succeeds (${applied.stderr.trim()})`);
  check(!applied.stdout.includes("AXOFLOW_TOOLS_TOKEN=") && !applied.stdout.includes("POSTGRES_PASSWORD="), "setup prints no secret");
  const backendEnvPath = path.join(installed, "backend.env");
  // The image turns the pull of the company boards on. This check must contact no job board.
  writeFileSync(backendEnvPath, `${readFileSync(backendEnvPath, "utf8")}AXOFLOW_PULL_JOBS=off\n`);
  const token = tokenOf(backendEnvPath);
  const dbPassword = readFileSync(path.join(installed, "db.env"), "utf8").match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1] ?? "";
  check(token.length >= 32 && dbPassword.length >= 16, "setup generates a token and a database password");
  const storeSecret = readFileSync(path.join(installed, "minio.env"), "utf8").match(/^MINIO_ROOT_PASSWORD=(.*)$/m)?.[1] ?? "";
  check(storeSecret.length >= 32 && !`${applied.stdout}${applied.stderr}`.includes(storeSecret), "setup generates the file store's secret and prints it nowhere");
  check(!history.includes(token) && !imageEnv.includes(token) && !history.includes(dbPassword), "the image's settings and history hold no token or password");
  const tailscaleCalls = existsSync(tailscaleLog) ? readFileSync(tailscaleLog, "utf8") : "";
  check(tailscaleCalls.includes(`serve --bg --https=8444 http://127.0.0.1:${backendPort}`), "setup asks Tailscale for HTTPS 8444");
  check(tailscaleCalls.includes(`serve --bg --https=8446 http://127.0.0.1:${dashboardPort}`), "setup asks Tailscale for HTTPS 8446 to the dashboard");
  check(!`${applied.stdout}${applied.stderr}${tailscaleCalls}`.includes(login), "the dashboard login is printed nowhere and sent to no command");
  check(!/443/.test(tailscaleCalls), "setup never touches the :443 Serve entry");
  const cronAfterOne = readFileSync(cronFile, "utf8");

  const again = await run("bash", [path.join(deployDir, "backend-setup.sh"), "dev", "--apply"], { env: setupEnv, input: "" });
  check(again.status === 0, "a second --apply succeeds");
  check(tokenOf(backendEnvPath) === token, "a second --apply keeps the token");
  check(readFileSync(cronFile, "utf8") === cronAfterOne, "a second --apply adds no second cron entry");

  // ---- what CI sends for each deploy: the image archive and the manifest of the scripts --------------------------
  const incoming = path.join(installed, "incoming");
  const manifest = SCRIPTS.map((name) => `${sha256(path.join(deployDir, name))}  ${name}\n`).join("");
  const deployScript = path.join(installed, "backend-deploy.sh");
  const deploy = async (commitToDeploy) => {
    const archive = path.join(incoming, `image-${commitToDeploy}.tar.gz`);
    const saved = await run("bash", ["-c", `set -o pipefail; docker save "$0" | gzip -1 >"$1"`, repoTag(commitToDeploy), archive]);
    if (saved.status !== 0) throw new Error(`the image for ${commitToDeploy} could not be saved: ${saved.stderr}`);
    writeFileSync(path.join(incoming, `scripts-${commitToDeploy}.sha256`), manifest);
    return run("bash", [deployScript, "dev", commitToDeploy], { env: setupEnv });
  };
  const restoreCommand = (file) => run("bash", [path.join(installed, "backend-restore.sh"), "dev", file], { env: setupEnv });
  const backupFiles = (kind) => readdirSync(path.join(installed, "backups")).filter((name) => name.startsWith(`${kind}-`)).sort();

  // ---- first deploy --------------------------------------------------------------------------------------------
  say("first deploy");
  const first = await deploy(commit);
  check(first.status === 0, `the first deploy succeeds (${first.stderr.trim().split("\n").slice(-2).join(" | ")})`);
  check(!`${first.stdout}${first.stderr}`.includes(token), "the deploy's output holds no token");
  check(await answers(names.backend, token, commit), "the running backend carries the commit and answers board and step only");
  const tools = await mcp(names.backend, token, { jsonrpc: "2.0", id: 2, method: "tools/list" }, backendPort);
  const toolNames = (tools.body?.result?.tools ?? []).map((tool) => tool.name).sort();
  check(JSON.stringify(toolNames) === JSON.stringify(["board", "step"]), "tools/list returns exactly board and step", JSON.stringify(tools));
  const unauthorized = await docker(["exec", names.backend, "curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "-H", "Host: cephilab.tail6bc98a.ts.net:8444", "-H", "Content-Type: application/json", "--data", "{}", `http://127.0.0.1:${backendPort}/mcp`]);
  check(unauthorized.stdout.trim() === "401", "without the token the endpoint answers 401");

  await checkWorker({ names, installed, workerTag, port: Number(env.AXOFLOW_WORKER_PORT) });

  // ---- a job moves one stage, and survives a container removal ----------------------------------------------------
  const added = await docker(["exec", names.backend, "axoflow-backend", "add", "--platform", "greenhouse", "--company", "Acme", "--title", "Engineer", "--url", "https://example.com/jobs/1"]);
  check(added.status === 0, "axoflow-backend add stores a job in the container");
  const stepped = await toolCall(names.backend, token, "step", { queue: "prepare" });
  check(stepped?.result === "moved", `step moves one job (${stepped?.result ?? "no answer"})`);
  check((await totalJobs(names.backend, token)) === 1, "the board counts the job");

  say("nightly backup");
  const backup = await run("bash", [path.join(installed, "backend-backup.sh"), "dev", "nightly"], { env: setupEnv });
  check(backup.status === 0, `a nightly backup is written (${backup.stderr.trim()})`);
  const backupFile = backup.stdout.match(/backup written: (.*)$/m)?.[1]?.trim() ?? "";
  const dumpFile = path.join(backupFile, "database.dump");
  check(backupFile !== "" && existsSync(dumpFile), "the backup set exists under its final name with its dump");
  check(backupFile !== "" && (statSync(backupFile).mode & 0o777) === 0o700 && (statSync(dumpFile).mode & 0o777) === 0o600, "the set is mode 700 and its dump 600");

  // ---- a second job after the backup, then a restore brings the earlier state back ---------------------------------
  await docker(["exec", names.backend, "axoflow-backend", "add", "--platform", "greenhouse", "--company", "Beta", "--title", "Lead", "--url", "https://example.com/jobs/2"]);
  check((await totalJobs(names.backend, token)) === 2, "a second job is added after the backup");

  say("restore");
  const restored = await restoreCommand(backupFile);
  check(restored.status === 0, `the restore succeeds (${restored.stderr.trim().split("\n").slice(-1)[0]})`);
  check((await totalJobs(names.backend, token)) === 1, "after the restore the database holds the earlier state", `${restored.stdout}${restored.stderr}`);
  const missing = await restoreCommand(path.join(root, "missing.dump"));
  check(missing.status !== 0 && (await totalJobs(names.backend, token)) === 1, "a missing file is refused and the data stays");

  // A damaged file: cut short, so it does not read back, and flipped in its data, so it reads back and fails to restore.
  // Both leave the data as it was and the backend answering.
  await docker(["exec", names.backend, "axoflow-backend", "add", "--platform", "greenhouse", "--company", "Gamma", "--title", "Ops", "--url", "https://example.com/jobs/3"]);
  check((await totalJobs(names.backend, token)) === 2, "a third job is added before the damaged restores");
  const dump = readFileSync(dumpFile);
  const truncated = path.join(root, "truncated.dump");
  writeFileSync(truncated, dump.subarray(0, Math.floor(dump.length / 2)));
  const cut = await restoreCommand(truncated);
  check(cut.status !== 0 && (await totalJobs(names.backend, token)) === 2, "a cut-short file is refused, and the data stays", `${cut.stdout}${cut.stderr}`);
  const flipped = Buffer.from(dump);
  for (let at = Math.floor(flipped.length / 3); at < Math.floor(flipped.length / 3) + 64 && at < flipped.length; at += 1) flipped[at] ^= 0xff;
  const damaged = path.join(root, "damaged.dump");
  writeFileSync(damaged, flipped);
  const damagedRestore = await restoreCommand(damaged);
  check(damagedRestore.status !== 0, "a damaged file that fails to restore exits non-zero");
  check((await totalJobs(names.backend, token)) === 2, "after the failed restore the current data is unchanged", `${damagedRestore.stdout}${damagedRestore.stderr}`);
  check(await answers(names.backend, token, commit), "after the failed restore the backend runs and answers on the same commit");
  const databases = await docker(["exec", names.db, "psql", "-U", "axoflow", "-d", "postgres", "-Atc", "SELECT datname FROM pg_database"]);
  check(databases.status === 0 && !/axoflow_restore_/.test(databases.stdout), "no restore database is left behind", databases.stderr);

  // ---- a restore that loses its session halfway -------------------------------------------------------------------
  say("interrupted restore");
  const interrupted = await new Promise((resolve) => {
    const child = spawn("bash", [path.join(installed, "backend-restore.sh"), "dev", backupFile], { env: setupEnv, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let sent = false;
    const read = (chunk) => {
      output += chunk;
      if (!sent && output.includes("stopping the backend")) sent = child.kill("SIGHUP");
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("close", (code) => resolve({ status: code, output, sent }));
  });
  check(interrupted.sent && interrupted.status !== 0, "a restore signalled after it stopped the backend exits non-zero", interrupted.output);
  check(await answers(names.backend, token, commit), "after the interrupted restore the backend runs and answers", interrupted.output);
  check((await totalJobs(names.backend, token)) === 2, "after the interrupted restore the current data is unchanged", interrupted.output);

  // ---- the containers are removed and the volume kept: the deploy takes a backup and keeps the data ----------------
  say("container removal");
  await docker(["rm", "-f", names.backend, names.db]);
  const beforeVolumeOnly = backupFiles("pre-change").length;
  const againDeploy = await deploy(commit);
  check(againDeploy.status === 0, "the same commit deploys again after both containers are removed", `${againDeploy.stdout}${againDeploy.stderr}`);
  check(backupFiles("pre-change").length > beforeVolumeOnly, "the deploy backed up the kept volume before it started (no container needed)");
  check((await totalJobs(names.backend, token)) === 2, "the jobs are still there after the containers were removed and deployed again");

  // ---- older images are removed, the current and the one before are kept ----------------------------------------
  say("images");
  const emptyContext = path.join(root, "empty-context");
  mkdirSync(emptyContext);
  const derive = async (sha, entrypoint) => {
    const derived = repoTag(sha);
    state.images.push(derived);
    const file = path.join(root, `Dockerfile.${sha.slice(0, 8)}`);
    writeFileSync(file, `FROM ${tag}\nLABEL org.opencontainers.image.revision="${sha}"\n${entrypoint ?? ""}\n`);
    return docker(["build", "--label", LABEL, "--file", file, "--tag", derived, emptyContext]);
  };
  const second = randomHex(20);
  const third = randomHex(20);
  const secondBuild = await derive(second);
  check(secondBuild.status === 0, "a second commit's image is built on the first", secondBuild.stderr);
  const secondDeploy = await deploy(second);
  check(secondDeploy.status === 0, "the second commit deploys", `${secondDeploy.stdout}${secondDeploy.stderr}`);
  // Built only now: the prune above removes images of this app that are not the current or the one before it.
  const thirdBuild = await derive(third);
  check(thirdBuild.status === 0, "a third commit's image is built", thirdBuild.stderr);
  const thirdDeploy = await deploy(third);
  check(thirdDeploy.status === 0, "the third commit deploys", `${thirdDeploy.stdout}${thirdDeploy.stderr}`);
  const imagesAfter = (await docker(["images", "--format", "{{.Repository}}:{{.Tag}}", names.repo])).stdout.split("\n").filter(Boolean);
  check(imagesAfter.includes(repoTag(third)) && imagesAfter.includes(repoTag(second)), "the current image and the one before it are kept");
  check(!imagesAfter.includes(repoTag(commit)), "an older image of this app is removed");
  check(await answers(names.backend, token, third), "the running backend is the third commit");
  const redeploy = await deploy(third);
  check(redeploy.status === 0, "a repeat deploy of the running commit succeeds", `${redeploy.stdout}${redeploy.stderr}`);
  const kept = (await docker(["images", "--format", "{{.Repository}}:{{.Tag}}", names.repo])).stdout.split("\n").filter(Boolean);
  check(kept.includes(repoTag(second)), "a repeat deploy keeps the image before the running one");

  // ---- a failed backup leaves the running version and its data alone ----------------------------------------------
  say("failures");
  const backups = path.join(installed, "backups");
  // A changed db.env makes Compose want to replace the database container, which must not happen before the backup.
  const dbEnv = path.join(installed, "db.env");
  const dbEnvBefore = readFileSync(dbEnv, "utf8");
  writeFileSync(dbEnv, `${dbEnvBefore}AXOFLOW_CHECK_CHANGED=1\n`);
  const databaseId = async () => (await docker(["inspect", "--format", "{{.Id}}", names.db])).stdout.trim();
  const idBefore = await databaseId();
  chmodSync(backups, 0o500);
  const badBackup = await deploy(third);
  chmodSync(backups, 0o700);
  check(badBackup.status !== 0 && /the running version is untouched/.test(badBackup.stderr), "a failed backup stops the deploy and says the running version is untouched", `${badBackup.stdout}${badBackup.stderr}`);
  check(idBefore !== "" && (await databaseId()) === idBefore, "after the failed backup the database container was not replaced");
  writeFileSync(dbEnv, dbEnvBefore);
  check(await answers(names.backend, token, third), "after the failed backup the same version still runs and answers");
  check((await totalJobs(names.backend, token)) === 2, "after the failed backup the data is still there");

  // ---- a changed installed script is refused before anything loads ---------------------------------------------
  writeFileSync(path.join(installed, "backend-backup.sh"), "#!/usr/bin/env bash\nexit 0\n");
  const drift = await deploy(third);
  check(drift.status !== 0 && /backend-setup\.sh dev --apply/.test(drift.stderr), "installed scripts that differ from the commit's copies stop the deploy", `${drift.stdout}${drift.stderr}`);
  copyFileSync(path.join(deployDir, "backend-backup.sh"), path.join(installed, "backend-backup.sh"));
  chmodSync(path.join(installed, "backend-backup.sh"), 0o755);

  // ---- a new image that does not start: the previous version is started again, and the output says how to restore -
  const badTag = repoTag(badCommit);
  state.images.push(badTag);
  const brokenFile = path.join(root, "Dockerfile.broken");
  const broken = `[ "$0" = check-storage ] && exec /usr/local/bin/axoflow-backend check-storage; exit 1`;
  writeFileSync(brokenFile, `FROM ${repoTag(third)}\nLABEL org.opencontainers.image.revision="${badCommit}"\nENTRYPOINT ${JSON.stringify(["/bin/sh", "-c", broken])}\n`);
  const badBuild = await docker(["build", "--label", LABEL, "--file", brokenFile, "--tag", badTag, emptyContext]);
  check(badBuild.status === 0, "a broken test image is built on top of the good one");
  const rolledBack = await deploy(badCommit);
  check(rolledBack.status !== 0, "a new version that does not answer fails the deploy");
  check(new RegExp(`previous version \\(${third}\\) is running again and answers`).test(rolledBack.stdout), "the previous version is started again and checked", rolledBack.stdout);
  check(/the database was NOT restored/.test(rolledBack.stderr), "the output says the database was not restored");
  check(new RegExp(`backend-restore\\.sh dev .*pre-change-`).test(rolledBack.stderr), "the output names this run's pre-change backup and the restore command");
  check(readFileSync(path.join(installed, "current-commit"), "utf8").trim() === third, "the recorded version is still the good commit");
  check((await totalJobs(names.backend, token)) === 2, "the data is still there after the rollback");

  // ---- the dashboard, in the built container, after the test jobs are added ---------------------------------------
  say("dashboard");
  const seeded = await docker(["exec", names.backend, "axoflow-backend", "add-test-jobs"]);
  check(seeded.status === 0 && /added 8 test jobs/.test(seeded.stdout), "add-test-jobs adds the eight test jobs in the container", `${seeded.stdout}${seeded.stderr}`);
  const refused = await dashboardGet(names.backend, "", dashboardPort);
  check(refused.status === 403, `the dashboard answers 403 without the login (${refused.status})`);
  const signedOut = await dashboardGet(names.backend, login, dashboardPort);
  check(signedOut.status === 401, `the dashboard answers 401 with the login and no session (${signedOut.status})`);
  const contract = await run("node", [path.join(repo, "packages", "api", "scripts", "validate-response.mjs"), "Error"], { input: signedOut.body });
  check(contract.status === 0 && signedOut.body.includes('"signed_out"'), "the refusal is the contract's signed_out error", contract.stderr);
  check((await totalJobs(names.backend, token)) === 10, "the board holds the two earlier jobs and the eight test jobs");

  // The built files, from the image itself, on the same origin as the API.
  const get = (route) => dashboardGet(names.backend, login, dashboardPort, route);
  const page = await get("/");
  check(page.status === 200 && page.type.startsWith("text/html") && page.body.includes('id="root"'), `/ is the built page (${page.status} ${page.type})`);
  const assets = [...page.body.matchAll(/(?:src|href)="([^"]*)"/g)].map((match) => match[1]);
  check(assets.length > 0 && assets.every((url) => url.startsWith("/assets/")), `the page's asset URLs start at /assets/, not /job-dev/ (${assets.join(", ")})`);
  for (const url of assets) {
    const asset = await get(url);
    const wanted = url.endsWith(".js") ? "text/javascript" : url.endsWith(".css") ? "text/css" : "";
    check(asset.status === 200 && asset.type.startsWith(wanted) && asset.body !== page.body, `${url} is served with its content type (${asset.status} ${asset.type})`);
  }
  const route = await get("/jobs/12");
  check(route.status === 200 && route.body === page.body, `a client route gets the page (${route.status})`);
  const noAsset = await get("/assets/missing.js");
  check(noAsset.status === 404, `a missing asset is 404 (${noAsset.status})`);
  const noApi = await get("/api/unknown");
  check(noApi.status === 401 && noApi.type.startsWith("application/json"), `an API path without a session is a JSON 401 (${noApi.status} ${noApi.type})`);
  check(!signedOut.body.includes(login), "the refusal does not contain the login");

  // ---- résumé files: the move, a backup, an emptied store and a restore ------------------------------------------
  say("résumé files");
  const sql = async (query) => (await docker(["exec", names.db, "psql", "-U", "axoflow", "-d", "axoflow", "-v", "ON_ERROR_STOP=1", "-Atc", query])).stdout.trim();
  const mc = (...args) =>
    docker(["exec", names.minio, "sh", "-c", 'MC_HOST_local="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000" exec mc --config-dir /tmp/.mc "$@"', "mc", ...args]);
  for (const text of ["%PDF-1.7 first invented", "%PDF-1.7 second invented"]) {
    await sql(`INSERT INTO resumes (file_name, pdf, uploaded_at_ms) VALUES ('invented.pdf', decode('${Buffer.from(text).toString("hex")}', 'hex'), 1)`);
  }
  // A dump as an earlier version made it: the PDFs are in the rows.
  const oldDump = path.join(installed, "backups", "old.dump");
  const dumped = await run("bash", ["-c", 'docker exec "$0" pg_dump --format=custom -U axoflow -d axoflow >"$1"', names.db, oldDump]);
  check(dumped.status === 0, "a .dump file holding the PDFs is made", dumped.stderr);

  const move = await docker(["exec", names.backend, "axoflow-backend", "move-resumes"]);
  check(move.status === 0 && /moved 2 résumés/.test(move.stdout), "move-resumes moves both PDFs to the store", `${move.stdout}${move.stderr}`);
  check((await sql("SELECT count(*) FROM resumes WHERE pdf IS NOT NULL")) === "0", "no row keeps a PDF after the move");
  const keys = (await sql("SELECT storage_key FROM resumes ORDER BY id")).split("\n").filter(Boolean);
  const storedRight = async () => {
    for (const key of keys) {
      const got = await mc("cat", `local/axoflow/${key}`);
      if (got.status !== 0 || createHash("sha256").update(got.stdout).digest("hex") !== key.slice(-64)) return false;
    }
    return keys.length === 2;
  };
  check(await storedRight(), "each stored file has the SHA-256 in its name");

  const withFiles = await run("bash", [path.join(installed, "backend-backup.sh"), "dev", "nightly"], { env: setupEnv });
  const set = withFiles.stdout.match(/backup written: (.*)$/m)?.[1]?.trim() ?? "";
  check(withFiles.status === 0 && set !== "" && readdirSync(path.join(set, "files")).length === 2, "a backup set holds both files", `${withFiles.stdout}${withFiles.stderr}`);

  const emptied = await mc("rm", "--recursive", "--force", "local/axoflow/resumes");
  check(emptied.status === 0 && (await mc("cat", `local/axoflow/${keys[0]}`)).status !== 0, "the store is emptied", emptied.stderr);
  const fromSet = await restoreCommand(set);
  check(fromSet.status === 0 && /2 résumé files were put back/.test(fromSet.stdout), "the restore puts the files back", `${fromSet.stdout}${fromSet.stderr}`);
  check(await storedRight(), "after the restore each file is in the store again");

  const fromDump = await restoreCommand(oldDump);
  check(fromDump.status === 0 && /moved 2 résumés/.test(fromDump.stdout), "a restored .dump file has its PDFs moved", `${fromDump.stdout}${fromDump.stderr}`);
  check((await sql("SELECT count(*) FROM resumes WHERE pdf IS NOT NULL")) === "0", "no row keeps a PDF after that move");

  // ---- the prod environment is refused -----------------------------------------------------------------------------
  const prod = await run("bash", [path.join(deployDir, "backend-setup.sh"), "prod"], { env: setupEnv });
  check(prod.status !== 0 && /prod is not set up yet/.test(prod.stderr), "prod is refused with a message that it is not set up yet");
  check(!existsSync(path.join(root, "prod")), "nothing for prod is created");
}

// ---- the worker -------------------------------------------------------------------------------------------------

// Five browsers, each on a virtual screen of its own, as the worker starts them. They load no address.
const FIVE_BROWSERS = `
import { launch } from "/app/apps/worker/src/browser.ts";
import { REAL_HOSTS } from "/app/apps/worker/src/hosts.ts";
const launched = await Promise.all([1, 2, 3, 4, 5].map(() => launch(REAL_HOSTS, "virtual")));
const sizes = await Promise.all(launched.map(async ({ browser }) => {
  const page = await browser.newPage();
  await page.setContent("<p>AxoFlow</p>");
  return (await page.screenshot({ type: "jpeg" })).byteLength;
}));
await Promise.all(launched.map((one) => one.close()));
console.log(sizes.filter((size) => size > 0).length);
`;

// Which of the given `host:port` pairs a raw connection from the worker's container reaches. No browser rule applies.
const REACH = `
import { connect } from "node:net";
const reached = await Promise.all(process.argv.slice(1).map((target) => new Promise((resolve) => {
  const [host, port] = target.split(":");
  const socket = connect({ host, port: Number(port) });
  const answer = (value) => { socket.destroy(); resolve(value); };
  socket.setTimeout(3000, () => answer(false));
  socket.on("connect", () => answer(true));
  socket.on("error", () => answer(false));
})));
console.log(JSON.stringify(reached));
`;

// Addresses that answer behind each range the firewall drops, and one public address that must stay reachable.
const BLOCKED = ["10.255.255.1", "172.16.255.1", "192.168.255.1", "169.254.200.1", "100.64.0.1"];
const PUBLIC = "203.0.113.1";

// A connection to one `host:port`, and a listener on every address. Both run under `node -e`.
const LISTEN = `require("node:net").createServer((socket) => socket.destroy()).listen(80, "0.0.0.0");`;

/**
 * A network of the firewall's own, inside one container, so that every address it names really answers: the worker's
 * side on a bridge-named link, this "server" in the middle, and a far host behind it that has an address in each blocked
 * range. The script is deploy/worker-firewall.sh itself. It changes nothing outside the container. It prints what
 * answered before the rules, with them, and after they are removed.
 */
export const FIREWALL_LAB = `
set -euo pipefail
ip netns add worker
ip netns add far
ip link add axoworker0 type veth peer name w0
ip link set w0 netns worker
ip link add f0 type veth peer name f1
ip link set f1 netns far
ip addr add 198.51.100.1/30 dev axoworker0
ip link set axoworker0 up
ip addr add 198.51.100.5/30 dev f0
ip link set f0 up
ip -n worker addr add 198.51.100.2/30 dev w0
ip -n worker link set w0 up
ip -n worker link set lo up
ip -n worker route add default via 198.51.100.1
ip -n far addr add 198.51.100.6/30 dev f1
ip -n far link set f1 up
ip -n far link set lo up
ip -n far route add default via 198.51.100.5
for address in ${BLOCKED.join(" ")} ${PUBLIC}; do
  ip -n far addr add "$address/32" dev lo
  ip route add "$address/32" via 198.51.100.6
done
echo 1 >/proc/sys/net/ipv4/ip_forward
ip netns exec far node -e "$LISTEN" </dev/null &
ip netns exec worker node -e "$LISTEN" </dev/null &
node -e "$LISTEN" </dev/null &
sleep 2
from_worker() {
  ip netns exec worker node --input-type=module -e "$REACH" -- ${[...BLOCKED, "198.51.100.1", PUBLIC].map((address) => `${address}:80`).join(" ")}
}
echo "open $(from_worker)"
bash /firewall/worker-firewall.sh apply
echo "walled $(from_worker)"
echo "reply $(node --input-type=module -e "$REACH" -- 198.51.100.2:80)"
bash /firewall/worker-firewall.sh remove
echo "removed $(from_worker)"
`;

async function checkFirewall(toolsTag) {
  const lab = await docker(
    [
      "run", "--rm", "-i", "--label", LABEL, "--privileged", "--network", "none", "--user", "root",
      "--env", "LISTEN", "--env", "REACH", "--volume", `${deployDir}:/firewall:ro`, "--entrypoint", "bash", toolsTag, "-s",
    ],
    { input: FIREWALL_LAB, env: { ...process.env, LISTEN, REACH } },
  );
  const found = Object.fromEntries(
    lab.stdout.split("\n").filter(Boolean).map((line) => [line.split(" ")[0], line.slice(line.indexOf(" ") + 1)]),
  );
  const all = (value) => JSON.stringify([...BLOCKED.map(() => value), value, true]);
  check(found.open === all(true), "without the firewall every private, link-local and tailnet address answers", `${lab.stdout}${lab.stderr}`);
  check(found.walled === all(false), "with the firewall only the public address answers: not the ranges, not the server itself", `${lab.stdout}${lab.stderr}`);
  check(found.reply === "[true]", "the server's own connection to the worker still gets its replies", `${lab.stdout}${lab.stderr}`);
  check(found.removed === all(true), "with the rules removed every address answers again", `${lab.stdout}${lab.stderr}`);
}

async function workerHealth(port, token, wanted) {
  let last = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const reply = await fetch(`http://127.0.0.1:${port}/health`, { headers: { Authorization: `Bearer ${token}` } });
      last = await reply.json();
      // Until its first check has passed the worker says "walls" and no browser version.
      if (last.problem === wanted && last.browser !== "") return last;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return last;
}

async function checkWorker({ names, installed, workerTag, port }) {
  say("the worker");
  const workerEnv = readFileSync(path.join(installed, "worker.env"), "utf8");
  const token = workerEnv.match(/^AXOFLOW_WORKER_TOKEN=(.*)$/m)?.[1] ?? "";
  check(token.length >= 32 && (statSync(path.join(installed, "worker.env")).mode & 0o777) === 0o600, "setup makes the worker's token in a mode 600 file");

  const inspected = await docker(["inspect", names.worker]);
  const container = inspected.status === 0 ? JSON.parse(inspected.stdout)[0] : null;
  check(container?.State.Running === true, "the deploy starts the worker", inspected.stderr);
  if (container === null) return;
  const host = container.HostConfig;
  check(!["", "root", "0"].includes(container.Config.User), `the worker runs as a non-root user (${container.Config.User})`);
  check(host.ReadonlyRootfs === true, "the worker's root is read-only");
  check((host.CapDrop ?? []).includes("ALL") && (host.CapAdd ?? []).length === 0 && !host.Privileged, "the worker has no capability");
  check(host.Memory === 8 * 1024 ** 3 && host.NanoCpus > 0, "the worker's memory and processors are limited");
  const published = Object.values(host.PortBindings ?? {}).flat();
  check(published.length === 1 && published[0].HostIp === "127.0.0.1", "the worker publishes on 127.0.0.1 only");
  check(!container.Config.Env.some((line) => /^(DATABASE_URL|ANTHROPIC_API_KEY|AXOFLOW_TOOLS_|AXOFLOW_STORAGE_|POSTGRES_|MINIO_)/.test(line)), "the worker holds no other secret");

  const open = await workerHealth(port, token, "walls");
  check(open?.ready === false && open?.problem === "walls", "without the firewall the worker is not ready", JSON.stringify(open));

  const five = await docker(["exec", names.worker, "node", "--input-type=module", "-e", FIVE_BROWSERS]);
  check(five.status === 0 && five.stdout.trim() === "5", "five browsers run at once on virtual screens", `${five.stdout}${five.stderr}`);

  // A listener on this machine, reached from the container by the network's gateway and by this machine's own address.
  const listener = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => listener.listen(0, "0.0.0.0", resolve));
  listener.unref();
  state.cleanups.push(() => listener.close());
  const gateway = (await docker(["network", "inspect", names.workerNetwork, "--format", "{{(index .IPAM.Config 0).Gateway}}"])).stdout.trim();
  const own = Object.values(os.networkInterfaces()).flat().find((one) => one.family === "IPv4" && !one.internal)?.address;
  const targets = [gateway, own].filter(Boolean).map((address) => `${address}:${listener.address().port}`);
  const reach = async () => {
    const result = await docker(["exec", names.worker, "node", "--input-type=module", "-e", REACH, "--", ...targets]);
    return result.status === 0 ? JSON.parse(result.stdout) : [result.stderr];
  };
  // Docker Desktop's gateway is its own virtual machine and not this one, so only Linux can show what is reached first.
  if (process.platform === "linux") {
    const before = await reach();
    check(before.every((value) => value === true), "without the firewall the container reaches this machine", JSON.stringify(before));
  }

  const toolsTag = `${names.workerRepo}-firewall:${randomHex(6)}`;
  state.images.push(toolsTag);
  const tools = await docker(["build", "--label", LABEL, "--tag", toolsTag, "-"], {
    input: `FROM ${workerTag}\nUSER root\nRUN apt-get update && apt-get install -y --no-install-recommends iptables iproute2\n`,
  });
  check(tools.status === 0, "an image with iptables builds", tools.stderr);
  await checkFirewall(toolsTag);

  const chain = `AXT-${names.workerBridge}`;
  const script = readFileSync(path.join(deployDir, "worker-firewall.sh"), "utf8");
  const firewall = [
    "run", "--rm", "-i", "--label", LABEL, "--privileged", "--network", "host", "--user", "root",
    "--env", `AXOFLOW_WORKER_BRIDGE=${names.workerBridge}`, "--env", `AXOFLOW_FIREWALL_CHAIN=${chain}`,
    "--entrypoint", "bash", toolsTag, "-s",
  ];
  // Registered after the images' removal, so it runs before it.
  state.cleanups.push(() => runSync("docker", [...firewall, "remove"], { input: script }));
  const applied = await docker([...firewall, "apply"], { input: script });
  check(applied.status === 0, "deploy/worker-firewall.sh applies", applied.stderr);
  const twice = await docker([...firewall, "apply"], { input: script });
  check(twice.status === 0, "applying it again succeeds", twice.stderr);

  const after = await reach();
  check(after.every((value) => value === false), "with the firewall the network alone blocks the gateway and this machine", JSON.stringify(after));
  await docker(["restart", names.worker]);
  const walled = await workerHealth(port, token, null);
  check(walled?.ready === true, "with both walls the worker is ready, and this machine still reaches it", JSON.stringify(walled));
}

function cleanupAll() {
  if (state.cleaning) return;
  state.cleaning = true;
  for (const cleanup of state.cleanups.reverse()) {
    try {
      cleanup();
    } catch (error) {
      say(`cleanup: ${error.message}`);
    }
  }
}

// Imported by the fast tests for makeTrialContext, which must not start the check.
const invokedDirectly = process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      say(`interrupted by ${signal}: removing what this check made`);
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
}
