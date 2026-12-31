// Tests for scripts/test-env.mjs. Most cases use a fake `docker` command on PATH, so they need no Docker daemon.
// Cargo and npm are faked the same way, so those starts do not build the backend or Vite.
// The live sign-in case starts the real disposable stack.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { withTempDir } from "./temp.mjs";
import { IMAGE, STORAGE_IMAGE } from "../with-test-db.mjs";
import { statePath, withRustupEnv } from "../test-env.mjs";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "test-env.mjs");
const SEEDED_EMAIL = "tester@example.com";
const SEEDED_PASSWORD = "axoflow-test-env-1";
const SESSION_COOKIE = "__Host-axoflow_session";

function fakeDocker(dir) {
  const log = path.join(dir, "docker.log");
  const running = path.join(dir, "docker.running");
  writeFileSync(log, "");
  writeFileSync(running, "");
  const script = `#!/bin/sh
echo "$@" >> "${log}"
running="${running}"
case "$1" in
  info) echo 28.0.1; exit 0 ;;
  context) echo unix:///var/run/docker.sock; exit 0 ;;
  run)
    name=""
    prev=""
    for a in "$@"; do
      if [ "$prev" = "--name" ]; then name="$a"; fi
      prev="$a"
    done
    echo "$name" >> "$running"
    echo "0123456789abcdef"
    exit 0 ;;
  inspect) echo running; exit 0 ;;
  logs) exit 0 ;;
  port)
    case "$*" in
      *9000*) echo "127.0.0.1:60002" ;;
      *) echo "127.0.0.1:60001" ;;
    esac
    exit 0 ;;
  exec) exit 0 ;;
  rm)
    name=""
    for a in "$@"; do
      case "$a" in
        -*) ;;
        rm) ;;
        *) name="$a" ;;
      esac
    done
    if [ -n "$name" ] && [ -f "$running" ]; then
      grep -v "^$name$" "$running" > "$running.tmp" || true
      mv "$running.tmp" "$running"
    fi
    exit 0 ;;
  ps) cat "$running"; exit 0 ;;
esac
exit 0
`;
  writeFileSync(path.join(dir, "docker"), script);
  chmodSync(path.join(dir, "docker"), 0o755);
  return { log, running };
}

function fakeCargo(dir, { seedEmail = "tester@example.com" } = {}) {
  const envLog = path.join(dir, "cargo.env");
  const argLog = path.join(dir, "cargo.args");
  const listener = path.join(dir, "listen-backend.mjs");
  writeFileSync(
    listener,
    `import http from "node:http";
import net from "node:net";
const dash = (process.env.AXOFLOW_DASHBOARD_ADDR || "127.0.0.1:8788").split(":").pop();
const tools = (process.env.AXOFLOW_TOOLS_ADDR || "127.0.0.1:8787").split(":").pop();
net.createServer().listen(Number(tools), "127.0.0.1");
http.createServer((req, res) => {
  if (req.method === "POST" && (req.url || "").startsWith("/api/session")) {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { parsed = {}; }
      if (parsed.email === ${JSON.stringify(seedEmail)} && parsed.password === ${JSON.stringify(SEEDED_PASSWORD)}) {
        res.writeHead(200, {
          "content-type": "application/json",
          "set-cookie": "axoflow-session=seeded",
        });
        res.end(JSON.stringify({ email: parsed.email, accountId: 1 }));
        return;
      }
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "wrong_login", message: "wrong" }));
    });
    return;
  }
  if ((req.url || "").startsWith("/api/jobs")) {
    if (!(req.headers.cookie || "").includes("axoflow-session=")) {
      res.writeHead(401);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      jobs: [{ id: 1, company: "Harbor Logistics (test)", title: "Platform Engineer", url: "https://example.com/test-found-full" }],
      pull: { searched: true },
      scoring: { ready: true },
      writing: { ready: true },
    }));
    return;
  }
  res.writeHead(404);
  res.end();
}).listen(Number(dash), "127.0.0.1");
`,
  );
  const script = `#!/bin/sh
echo "$@" >> "${argLog}"
env | sort > "${envLog}"
case " $* " in
  *" seed-test-env "*) echo "seeded ${seedEmail}"; exit 0 ;;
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
  const parent = path.join(dir, "npm-parent.mjs");
  writeFileSync(
    listener,
    `import http from "node:http";
const args = process.argv.slice(2);
const i = args.indexOf("--port");
const port = i >= 0 ? Number(args[i + 1]) : 5173;
const backend = process.env.AXOFLOW_DASHBOARD_ADDR || "127.0.0.1:8788";
const [host, backendPort] = backend.split(":");
http.createServer((req, res) => {
  if ((req.url || "").startsWith("/api")) {
    const proxy = http.request({
      hostname: host,
      port: Number(backendPort),
      path: req.url,
      method: req.method,
      headers: {
        ...req.headers,
        host: backend,
        "tailscale-user-login": process.env.AXOFLOW_DASHBOARD_LOGIN || "dev@example.com",
      },
    }, (incoming) => {
      res.writeHead(incoming.statusCode || 500, incoming.headers);
      incoming.pipe(res);
    });
    proxy.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(proxy);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end("<!doctype html><title>AxoFlow</title><div id=root></div>");
}).listen(port, "127.0.0.1");
`,
  );
  writeFileSync(
    parent,
    `import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
appendFileSync(${JSON.stringify(argLog)}, process.argv.slice(2).join(" ") + "\\n");
writeFileSync(${JSON.stringify(envLog)}, Object.entries(process.env).map(([k, v]) => k + "=" + v).sort().join("\\n") + "\\n");
spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(listener)}, ...process.argv.slice(2)], { stdio: "ignore" });
process.on("SIGTERM", () => process.exit(0));
setInterval(() => {}, 1 << 30);
`,
  );
  const script = `#!/bin/sh
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(parent)} "$@"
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

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function waitUntilClosed(port, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await portOpen(port))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`127.0.0.1:${port} still listening`);
}

function printed(stdout) {
  const match = /http:\/\/127\.0\.0\.1:(\d+)\s+(\S+@\S+)/.exec(stdout);
  assert.ok(match, stdout);
  return { url: `http://127.0.0.1:${match[1]}`, port: Number(match[1]), email: match[2] };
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
  while (!/http:\/\/127\.0\.0\.1:\d+\s+\S+@\S+/.test(stdout) && Date.now() < deadline) {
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
      const npm = fakeNpm(dir);
      const { child, stdout, stderr, exited, ended } = await startUntilPrinted(dir, binEnv(dir));
      assert.equal(ended, null, `start stayed up: ${stdout}\n${stderr}`);
      assert.match(stdout, /http:\/\/127\.0\.0\.1:\d+/);
      const cargoEnv = readFileSync(cargo.envLog, "utf8");
      const npmEnv = readFileSync(npm.envLog, "utf8");
      const addr = /AXOFLOW_DASHBOARD_ADDR=(.+)/.exec(cargoEnv)?.[1]?.trim();
      const viteAddr = /AXOFLOW_DASHBOARD_ADDR=(.+)/.exec(npmEnv)?.[1]?.trim();
      assert.ok(addr, cargoEnv);
      assert.notEqual(addr, "127.0.0.1:8788");
      assert.match(addr, /^127\.0\.0\.1:\d+$/);
      assert.equal(viteAddr, addr);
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
    const docker = fakeDocker(dir);
    const cargo = fakeCargo(dir);
    fakeNpm(dir);
    const { child, stdout, stderr, exited, ended } = await startUntilPrinted(dir, binEnv(dir));
    assert.equal(ended, null, `start stayed up: ${stdout}\n${stderr}`);
    const { port } = printed(stdout);
    assert.match(stdout, /tester@example\.com/);
    const calls = readFileSync(docker.log, "utf8");
    assert.ok(calls.includes(IMAGE), "the pinned Postgres image is used");
    assert.ok(calls.includes(STORAGE_IMAGE), "the pinned MinIO image is used");
    assert.match(calls, /run --detach --name axoflow-env-[0-9a-f]+ /);
    assert.match(calls, /--label axoflow-env/);
    assert.doesNotMatch(calls, /--name axoflow-test-/);
    const cargoEnv = readFileSync(cargo.envLog, "utf8");
    assert.equal(cargoEnv.includes("ANTHROPIC_API_KEY="), false);
    assert.match(cargoEnv, /AXOFLOW_STATIONS=stand-in/);
    assert.match(cargoEnv, /AXOFLOW_TEST_ENV=1/);
    const cargoArgs = readFileSync(cargo.argLog, "utf8");
    assert.match(cargoArgs, /seed-test-env/);
    const stopped = stop(dir, binEnv(dir));
    assert.equal(stopped.status, 0, stopped.stderr);
    await waitUntilClosed(port);
    await exited;
    child.kill("SIGTERM");
    const rms = readFileSync(docker.log, "utf8")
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

test("stop does not kill PIDs or remove containers named in a tampered state file", async () => {
  await withTempDirAsync(async (dir) => {
    const docker = fakeDocker(dir);
    fakeCargo(dir);
    fakeNpm(dir);
    const dummy = spawn(process.execPath, [
      "-e",
      "require('net').createServer().listen(0, '127.0.0.1'); setInterval(() => {}, 1 << 30);",
    ]);
    try {
      writeFileSync(
        statePath(dir),
        `${JSON.stringify({ postgres: "postgres-prod", minio: "axoflow-test-other", backendPid: dummy.pid, vitePid: dummy.pid }, null, 2)}\n`,
      );
      const stopped = stop(dir, binEnv(dir));
      assert.notEqual(stopped.status, 0);
      assert.match(`${stopped.stdout}${stopped.stderr}`, /axoflow-env-\*/);
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.doesNotThrow(() => process.kill(dummy.pid, 0), "a PID from a tampered state file was killed");
      assert.doesNotMatch(readFileSync(docker.log, "utf8"), /rm -f postgres-prod|rm -f axoflow-test-other/);
    } finally {
      dummy.kill("SIGTERM");
      dummy.unref();
    }
  });
});

test("stop does not follow a state symlink", async () => {
  await withTempDirAsync(async (dir) => {
    const docker = fakeDocker(dir);
    fakeCargo(dir);
    fakeNpm(dir);
    const dummy = spawn(process.execPath, [
      "-e",
      "require('net').createServer().listen(0, '127.0.0.1'); setInterval(() => {}, 1 << 30);",
    ]);
    try {
      const evil = path.join(dir, "evil.json");
      writeFileSync(
        evil,
        `${JSON.stringify({ postgres: "postgres-prod", backendPid: dummy.pid, vitePid: dummy.pid }, null, 2)}\n`,
      );
      symlinkSync(evil, statePath(dir));
      const stopped = stop(dir, binEnv(dir));
      assert.notEqual(stopped.status, 0);
      assert.match(`${stopped.stdout}${stopped.stderr}`, /owned by this user|regular file/);
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.doesNotThrow(() => process.kill(dummy.pid, 0), "a PID from a symlinked state file was killed");
      assert.doesNotMatch(readFileSync(docker.log, "utf8"), /rm -f postgres-prod/);
    } finally {
      dummy.kill("SIGTERM");
      dummy.unref();
    }
  });
});

test("cargo still finds the rustup toolchain when HOME is a temp directory", () => {
  const env = withRustupEnv({ HOME: "/tmp/axoflow-no-rustup-home" });
  assert.ok(env.RUSTUP_HOME, "RUSTUP_HOME is set from the installed toolchain");
  const cargo = spawnSync("cargo", ["--version"], {
    encoding: "utf8",
    env: { ...process.env, HOME: "/tmp/axoflow-no-rustup-home", RUSTUP_HOME: env.RUSTUP_HOME, CARGO_HOME: env.CARGO_HOME },
  });
  assert.equal(cargo.status, 0, cargo.stderr);
  assert.match(cargo.stdout, /cargo /);
});

test("the printed dashboard URL signs in with the seeded credentials and shows seeded jobs from the live API", async () => {
  await withTempDirAsync(async (dir) => {
    const env = { ...process.env, HOME: dir };
    const { child, stdout, stderr, exited, ended } = await startUntilPrinted(dir, env, 600_000);
    try {
      assert.equal(ended, null, `start stayed up: ${stdout}\n${stderr}`);
      const { url, email } = printed(stdout);
      assert.equal(email, SEEDED_EMAIL);
      const page = await fetch(url);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.equal(html.includes("Sample data"), false);
      assert.equal(html.includes("Northwind Analytics"), false);
      const login = await fetch(new URL("/api/session", url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: url,
        },
        body: JSON.stringify({ email: SEEDED_EMAIL, password: SEEDED_PASSWORD }),
      });
      const loginBody = await login.text();
      assert.equal(login.status, 200, loginBody);
      const setCookie = login.headers.getSetCookie?.() ?? [];
      const cookieHeader = setCookie.join("\n") || login.headers.get("set-cookie") || "";
      assert.match(cookieHeader, new RegExp(`(?:^|\\n)${SESSION_COOKIE}=`));
      assert.equal(cookieHeader.includes("axoflow-session="), false);
      const token = new RegExp(`${SESSION_COOKIE}=([^;\\s]+)`).exec(cookieHeader)?.[1];
      assert.ok(token, cookieHeader);
      const jobs = await fetch(new URL("/api/jobs", url), {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      });
      const jobsBody = await jobs.text();
      assert.equal(jobs.status, 200, jobsBody);
      const body = JSON.parse(jobsBody);
      assert.equal(Array.isArray(body.jobs), true, jobsBody);
      assert.equal(
        body.jobs.some((job) => job.company === "Northwind Analytics"),
        false,
        jobsBody,
      );
      const seeded = body.jobs.find(
        (job) => job.company === "Harbor Logistics (test)" && job.title === "Platform Engineer",
      );
      assert.ok(seeded, jobsBody);
    } finally {
      stop(dir, env);
      child.kill("SIGTERM");
      await exited;
    }
  });
});

test("start after stop seeds again and a second stop leaves no container of that run", async () => {
  await withTempDirAsync(async (dir) => {
    const docker = fakeDocker(dir);
    const cargo = fakeCargo(dir);
    fakeNpm(dir);
    const env = binEnv(dir);
    const first = await startUntilPrinted(dir, env);
    assert.equal(first.ended, null, `first start stayed up: ${first.stdout}\n${first.stderr}`);
    const firstNames = readFileSync(docker.running, "utf8").trim().split("\n").filter(Boolean);
    assert.ok(firstNames.length >= 2, firstNames.join("\n"));
    const stopped = stop(dir, env);
    assert.equal(stopped.status, 0, stopped.stderr);
    await first.exited;
    first.child.kill("SIGTERM");
    const second = await startUntilPrinted(dir, env);
    assert.equal(second.ended, null, `second start stayed up: ${second.stdout}\n${second.stderr}`);
    const cargoArgs = readFileSync(cargo.argLog, "utf8");
    assert.equal([...cargoArgs.matchAll(/seed-test-env/g)].length, 2);
    const secondNames = readFileSync(docker.running, "utf8").trim().split("\n").filter(Boolean);
    assert.ok(secondNames.length >= 2, secondNames.join("\n"));
    for (const name of firstNames) {
      assert.equal(secondNames.includes(name), false, `${name} was reused`);
    }
    const stoppedAgain = stop(dir, env);
    assert.equal(stoppedAgain.status, 0, stoppedAgain.stderr);
    await second.exited;
    second.child.kill("SIGTERM");
    const leftover = readFileSync(docker.running, "utf8").trim();
    assert.equal(leftover, "");
    assert.equal(existsSync(statePath(dir)), false);
  });
});

test("the printed email is the one seed-test-env printed, not the script constant", async () => {
  await withTempDirAsync(async (dir) => {
    fakeDocker(dir);
    fakeCargo(dir, { seedEmail: "other@example.com" });
    fakeNpm(dir);
    const { child, stdout, stderr, exited, ended } = await startUntilPrinted(dir, binEnv(dir));
    assert.equal(ended, null, `start stayed up: ${stdout}\n${stderr}`);
    const { email } = printed(stdout);
    assert.equal(email, "other@example.com");
    assert.equal(stdout.includes("tester@example.com"), false);
    stop(dir, binEnv(dir));
    await exited;
    child.kill("SIGTERM");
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
