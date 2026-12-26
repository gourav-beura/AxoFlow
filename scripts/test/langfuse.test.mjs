// deploy/langfuse-setup.sh on a temporary folder, part of `npm run check`: the plan, the apply, a second apply, each
// refusal, closing sign-up, the retention read-back and the secrets. Docker and curl are stubs that record their calls
// and keep a little state, so nothing on this machine is changed. The one exception is the Compose file, which
// `docker compose config` renders without starting anything.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withTempDir } from "./temp.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const deploy = path.join(repo, "deploy");
const read = (file) => readFileSync(path.join(repo, file), "utf8");
const snippet = read("deploy/langfuse-nginx.conf");
const COMMIT = "58e5d187de71b1c0507f7ec3b2cd24bc9e6d1425";
const LIMIT_MS = 60_000;
const TABLES = ["events_full", "events_core", "observations", "traces", "scores", "blob_storage_file_log"];
const VOLUMES = ["postgres", "clickhouse", "redis", "minio"].map((name) => `axoflow-langfuse-${name}`);
const NGINX = `server {
    listen 80;
    location /git/ {
        proxy_pass http://forgejo:3000/;
    }

    location /jobs/ {
        proxy_pass http://axoflow-prod:80/;
    }
}
`;
const BACKEND_ENV = "DATABASE_URL=kept\n# a comment\nAXOFLOW_LANGFUSE_URL=http://127.0.0.1:1\nAXOFLOW_TOOLS_TOKEN=kept-too";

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
const PORT = await freePort();

const DOCKER = `#!/usr/bin/env bash
echo "docker $*" >>"$STUB/calls.log"
last="\${@: -1}"
case "$*" in
  info*) [[ ! -f "$STUB/docker-down" ]] ;;
  "compose version"*) [[ ! -f "$STUB/no-compose" ]] ;;
  "buildx version"*) exit 0 ;;
  "volume inspect"*) [[ -f "$STUB/volume-$last" ]] ;;
  "volume create"*) touch "$STUB/volume-$last" ;;
  "image inspect"*) cat "$STUB/image" 2>/dev/null ;;
  build*)
    # Another person adds a route to the shared file while the image is built.
    [[ -f "$STUB/nginx-during-build" ]] && cp "$STUB/nginx-during-build" "$AXOFLOW_NGINX_CONF"
    [[ ! -f "$STUB/build-fails" ]] && echo ${COMMIT} >"$STUB/image" ;;
  "network inspect"*) exit 0 ;;
  *"{{.State.Status}} forgejo-nginx") echo running ;;
  *"{{.State.Status}}"*) [[ -f "$STUB/up" ]] && echo running ;;
  compose*) [[ "$*" == *" up "* ]] && touch "$STUB/up"; exit 0 ;;
  "exec forgejo-nginx nginx -t") [[ ! -f "$STUB/nginx-bad" ]] ;;
  "exec forgejo-nginx nginx -s reload") [[ ! -f "$STUB/reload-fails" ]] ;;
  "exec forgejo-nginx "*) exit 0 ;;
  *"wget -q"*) if [[ -f "$STUB/worker-hangs" ]]; then exec sleep 40; fi ;;
  *"ilm rule import"*) cat >"$STUB/rules.json" ;;
  *"ilm rule export"*) if [[ -f "$STUB/rules-lost" ]]; then echo '{"Rules":[]}'; else cat "$STUB/rules.json"; fi ;;
  *psql*) cat "$STUB/accounts" 2>/dev/null || echo 0 ;;
  *"SYSTEM FLUSH LOGS"*) exit 0 ;;
  *"SELECT name FROM system.tables"*) cat "$STUB/old-logs" 2>/dev/null; exit 0 ;;
  *"DROP TABLE IF EXISTS system."*)
    table=\${last#DROP TABLE IF EXISTS system.}; grep -vx "\${table% SYNC}" "$STUB/old-logs" >"$STUB/old-logs.new"
    mv "$STUB/old-logs.new" "$STUB/old-logs" ;;
  *"SELECT engine_full"*"name = 'query_log'"*)
    # The TTL of this one comes from the config file, not from a statement of the setup.
    [[ "$*" == *"database = 'system'"* ]] || exit 1
    if [[ -f "$STUB/no-ttl-query_log" ]]; then
      echo "MergeTree PARTITION BY toYYYYMM(event_date) ORDER BY event_time SETTINGS index_granularity = 8192"
    else
      echo "MergeTree PARTITION BY toYYYYMM(event_date) ORDER BY event_time TTL event_date + toIntervalDay(30)"
    fi ;;
  *"ALTER TABLE "*) table=\${last#ALTER TABLE }; touch "$STUB/ttl-\${table%% *}" ;;
  *"SELECT engine_full"*)
    table=\${last%\\'}; table=\${table##*\\'}
    if [[ -f "$STUB/ttl-$table" && ! -f "$STUB/no-ttl-$table" ]]; then
      echo "MergeTree ORDER BY id TTL toDate(start_time) + toIntervalDay(30) SETTINGS index_granularity = 8192"
    else
      echo "MergeTree ORDER BY id SETTINGS index_granularity = 8192"
    fi ;;
  *) exit 0 ;;
esac
`;
const CURL = `#!/usr/bin/env bash
echo "curl $*" >>"$STUB/calls.log"
printf 200
`;

const TAILSCALE = `#!/usr/bin/env bash
echo "tailscale $*" >>"$STUB/calls.log"
[[ -f "$STUB/tailscale-down" ]] && exit 1
case "$*" in
  "status --json") cat "$STUB/tailscale-status" 2>/dev/null || echo '{"BackendState":"Running"}' ;;
  "serve status --json") cat "$STUB/serve" 2>/dev/null || echo '{"TCP":{"443":{"HTTPS":true}}}' ;;
  *) exit 1 ;;
esac
`;

// One server in a temporary folder.
function server(dir, { nginx = NGINX, backendEnv = BACKEND_ENV } = {}) {
  const stub = path.join(dir, "stub");
  const bin = path.join(dir, "bin");
  const root = path.join(dir, "root");
  const nginxConf = path.join(dir, "forgejo.conf");
  const backend = path.join(root, "dev/backend");
  mkdirSync(stub, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(backend, { recursive: true });
  writeFileSync(path.join(stub, "calls.log"), "");
  writeFileSync(nginxConf, nginx);
  if (backendEnv !== null) {
    writeFileSync(path.join(backend, "backend.env"), backendEnv);
    chmodSync(path.join(backend, "backend.env"), 0o640);
  }
  for (const [name, body] of [["docker", DOCKER], ["curl", CURL], ["tailscale", TAILSCALE]]) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    STUB: stub,
    AXOFLOW_ROOT: root,
    AXOFLOW_DOCKER: path.join(bin, "docker"),
    AXOFLOW_TAILSCALE: path.join(bin, "tailscale"),
    AXOFLOW_NGINX_CONF: nginxConf,
    AXOFLOW_LANGFUSE_WAIT_SECONDS: "1",
    LF_PORT: String(PORT),
  };
  const run = (...args) =>
    spawnSync("bash", [path.join(deploy, "langfuse-setup.sh"), ...args], { encoding: "utf8", env, timeout: LIMIT_MS });
  const langfuse = path.join(root, "langfuse");
  return {
    run,
    stub,
    nginxConf,
    langfuse,
    mark: (name, text = "") => writeFileSync(path.join(stub, name), text),
    calls: () => readFileSync(path.join(stub, "calls.log"), "utf8"),
    conf: () => readFileSync(nginxConf, "utf8"),
    secrets: () => readFileSync(path.join(langfuse, "langfuse.env"), "utf8"),
    backendEnv: () => readFileSync(path.join(backend, "backend.env"), "utf8"),
    backendMode: () => statSync(path.join(backend, "backend.env")).mode & 0o777,
    backups: () => readdirSync(dir).filter((name) => name.startsWith("forgejo.conf.bak")),
  };
}

// The calls that change something.
const changes = (calls) =>
  calls.split("\n").filter((call) => /docker (build |volume create|compose .* up |exec forgejo-nginx|exec -i |exec .*(ALTER|DROP))/.test(call));

const secretValues = (text) =>
  [...text.matchAll(/^(?:\w*PASSWORD|SALT|ENCRYPTION_KEY|NEXTAUTH_SECRET|\w*_KEY)=(.+)$/gm)].map((match) => match[1]);

test("the Langfuse scripts are valid bash", () => {
  for (const name of ["langfuse-setup.sh", "langfuse-env.sh"]) {
    const result = spawnSync("bash", ["-n", path.join(deploy, name)], { encoding: "utf8" });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
});

test("the plan lists what setup would do, with no secret, and changes nothing", () => {
  withTempDir((dir) => {
    const host = server(dir);
    const result = host.run();
    assert.equal(result.status, 0, result.stderr);
    for (const text of [
      `build the web image axoflow-langfuse-web:4.105.0-llmops from https://github.com/langfuse/langfuse.git#${COMMIT}`,
      "NEXT_PUBLIC_BASE_PATH=/llmops",
      "langfuse/langfuse-worker:4.105.0@sha256:",
      "(6 GiB, 4 CPUs)",
      `127.0.0.1:${PORT}`,
      "create the external volume axoflow-langfuse-clickhouse",
      "langfuse.env",
      "30 days",
      "AXOFLOW_LANGFUSE_URL=",
      "AXOFLOW_LANGFUSE_PROJECT_ID=",
      "AXOFLOW_LANGFUSE_SECRET_KEY=",
      "location ^~ /llmops/",
      "https://cephilab.tail6bc98a.ts.net/llmops",
      "Nothing was changed",
    ]) {
      assert.ok(result.stdout.includes(text), `${text}\n${result.stdout}`);
    }
    assert.doesNotMatch(result.stdout, /sk-lf-|pk-lf-|8448/);
    assert.deepEqual(changes(host.calls()), []);
    assert.equal(existsSync(host.langfuse), false);
    assert.equal(host.conf(), NGINX);
    assert.equal(host.backendEnv(), BACKEND_ENV);
  });
});

test("apply builds, starts, sets the retention, adds the lines and the route last, and a second apply keeps them", () => {
  withTempDir((dir) => {
    const host = server(dir);
    const first = host.run("--apply");
    assert.equal(first.status, 0, first.stderr + first.stdout);

    const secrets = host.secrets();
    assert.equal(statSync(path.join(host.langfuse, "langfuse.env")).mode & 0o777, 0o600);
    assert.equal(statSync(host.langfuse).mode & 0o777, 0o700);
    assert.doesNotMatch(secrets, /["']/, "no value is quoted");
    assert.match(secrets, /^ENCRYPTION_KEY=[0-9a-f]{64}$/m);
    assert.match(secrets, /^LANGFUSE_INIT_PROJECT_PUBLIC_KEY=pk-lf-\w{32}$/m);
    const key = secrets.match(/^LANGFUSE_INIT_PROJECT_SECRET_KEY=(sk-lf-\w{48})$/m)[1];

    // The other lines and the mode are as they were; the wrong line is replaced and the missing ones are added.
    assert.equal(
      host.backendEnv(),
      `DATABASE_URL=kept\n# a comment\nAXOFLOW_LANGFUSE_URL=http://127.0.0.1:${PORT}/llmops\nAXOFLOW_TOOLS_TOKEN=kept-too\n` +
        `AXOFLOW_LANGFUSE_PROJECT_ID=axoflow-dev\nAXOFLOW_LANGFUSE_SECRET_KEY=${key}\n`,
    );
    assert.equal(host.backendMode(), 0o640);
    assert.equal(existsSync(path.join(dir, "root/dev/backend/.lock")), false, "the deploy lock is released");

    const calls = host.calls();
    assert.match(calls, new RegExp(`build --build-arg NEXT_PUBLIC_BASE_PATH=/llmops .*-f web/Dockerfile .*#${COMMIT}`));
    for (const volume of VOLUMES) assert.ok(calls.includes(`volume create --label axoflow-langfuse=1 ${volume}`), volume);
    for (const table of TABLES) assert.match(calls, new RegExp(`ALTER TABLE ${table} MODIFY TTL toDate\\(\\w+\\) \\+ INTERVAL 30 DAY DELETE`));
    assert.deepEqual(JSON.parse(readFileSync(path.join(host.stub, "rules.json"), "utf8")).Rules.map((rule) => [rule.Filter.Prefix, rule.Expiration.Days]), [["events/", 30]]);
    assert.ok(calls.includes(`http://127.0.0.1:${PORT}/llmops/api/public/ready`), "web is asked under its base path");
    assert.ok(calls.includes("wget -q -O /dev/null -T 5 http://127.0.0.1:3030/api/health"), "and the worker");
    const order = ["docker build", " up -d", "ALTER TABLE", "ilm rule export", "nginx -t", "nginx -s reload"].map((text) => calls.indexOf(text));
    assert.ok(order.every((at, index) => at >= 0 && at > (order[index - 1] ?? -1)), `${order}\n${calls}`);

    // Only the snippet was added to the shared nginx, and the file before it is kept.
    assert.equal(host.conf(), `${NGINX.trimEnd().slice(0, -1)}\n${snippet}}\n`);
    assert.deepEqual(host.backups(), ["forgejo.conf.bak.axoflow-llmops"]);
    assert.equal(readFileSync(path.join(dir, "forgejo.conf.bak.axoflow-llmops"), "utf8"), NGINX);

    for (const secret of secretValues(secrets)) {
      for (const [where, text] of [["stdout", first.stdout], ["stderr", first.stderr], ["arguments", calls]]) {
        assert.ok(!text.includes(secret), `a secret is in ${where}`);
      }
    }

    writeFileSync(path.join(host.stub, "calls.log"), "");
    const conf = host.conf();
    const backendEnv = host.backendEnv();
    const second = host.run("--apply");
    assert.equal(second.status, 0, second.stderr);
    assert.equal(host.secrets(), secrets);
    assert.equal(host.backendEnv(), backendEnv);
    assert.equal(host.conf(), conf);
    assert.deepEqual(host.backups(), ["forgejo.conf.bak.axoflow-llmops"]);
    assert.doesNotMatch(host.calls(), /docker build |volume create|ALTER TABLE|nginx -s reload/);
    assert.match(host.calls(), / up -d --remove-orphans/);
  });
});

test("setup refuses an unsafe start, with or without --apply, and changes nothing", async () => {
  const cases = [
    ["Docker is not running", (host) => host.mark("docker-down")],
    ["Compose plugin", (host) => host.mark("no-compose")],
    ["langfuse.env is missing", (host) => host.mark("volume-axoflow-langfuse-clickhouse")],
    ["dev backend is not set up", () => {}, { backendEnv: null }],
    ["by hand", () => {}, { nginx: "server {\n    location /llmops/ {\n        return 404;\n    }\n}\n" }],
    ["Tailscale is not running", (host) => host.mark("tailscale-down")],
    ["Tailscale is not running", (host) => host.mark("tailscale-status", '{"BackendState":"Stopped"}')],
    ["Funnel", (host) => host.mark("serve", '{"AllowFunnel":{"cephilab.tail6bc98a.ts.net:443":true}}')],
    ["Funnel", (host) => host.mark("serve", '{"Foreground":{"a":{"AllowFunnel":{"cephilab.tail6bc98a.ts.net:443":true}}}}')],
    ["could not be understood", (host) => host.mark("serve", "not JSON")],
  ];
  for (const [message, arrange, options] of cases) {
    for (const args of [[], ["--apply"]]) {
      withTempDir((dir) => {
        const host = server(dir, options);
        arrange(host);
        const conf = host.conf();
        const result = host.run(...args);
        assert.notEqual(result.status, 0, message);
        assert.ok(result.stderr.includes(message), `${message}: ${result.stderr}`);
        assert.deepEqual(changes(host.calls()), [], message);
        assert.equal(existsSync(host.langfuse), false, message);
        assert.equal(host.conf(), conf, message);
      });
    }
  }
  // Another program holds the port.
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(PORT, "127.0.0.1", resolve));
  try {
    withTempDir((dir) => {
      const host = server(dir);
      const result = host.run("--apply");
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(`port ${PORT} .*used by something else`));
      assert.deepEqual(changes(host.calls()), []);
    });
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test("a failed build changes nothing else", () => {
  withTempDir((dir) => {
    const host = server(dir);
    host.mark("build-fails");
    const result = host.run("--apply");
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(host.langfuse), false);
    assert.equal(host.conf(), NGINX);
    assert.doesNotMatch(host.calls(), /volume create| up -d/);
  });
});

test("a route added to the shared file during the build is kept", () => {
  withTempDir((dir) => {
    const host = server(dir);
    const changed = `${NGINX.trimEnd().slice(0, -1)}\n    location /new/ {\n        return 204;\n    }\n}\n`;
    host.mark("nginx-during-build", changed);
    const result = host.run("--apply");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(host.conf(), `${changed.trimEnd().slice(0, -1)}\n${snippet}}\n`);
    assert.equal(readFileSync(path.join(dir, "forgejo.conf.bak.axoflow-llmops"), "utf8"), changed);
  });
});

test("after a failed reload, the next apply tests and reloads nginx", () => {
  withTempDir((dir) => {
    const host = server(dir);
    host.mark("reload-fails");
    const first = host.run("--apply");
    assert.notEqual(first.status, 0);
    assert.match(first.stderr, /could not be reloaded.*--apply again/);
    rmSync(path.join(host.stub, "reload-fails"));
    writeFileSync(path.join(host.stub, "calls.log"), "");
    const second = host.run("--apply");
    assert.equal(second.status, 0, second.stderr);
    assert.match(host.calls(), /nginx -t[\s\S]*nginx -s reload/);
    writeFileSync(path.join(host.stub, "calls.log"), "");
    assert.equal(host.run("--apply").status, 0);
    assert.doesNotMatch(host.calls(), /nginx -s reload/);
  });
});

test("the wait for the services ends on time when one does not answer", () => {
  withTempDir((dir) => {
    const host = server(dir);
    host.mark("worker-hangs");
    const started = Date.now();
    const result = host.run("--apply");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /was not ready in time/);
    assert.ok(Date.now() - started < 20_000, `${Date.now() - started} ms`);
  });
});

test("a table or a rule missing on the read-back fails the setup by name, before the lines and the route", () => {
  for (const [marker, message] of [["no-ttl-scores", "table scores has no 30-day TTL"], ["no-ttl-query_log", "table system.query_log has no 30-day TTL"], ["rules-lost", "expiry rule for events/ is missing"]]) {
    withTempDir((dir) => {
      const host = server(dir);
      host.mark(marker);
      const result = host.run("--apply");
      assert.notEqual(result.status, 0, message);
      assert.ok(result.stderr.includes(message), result.stderr);
      assert.equal(host.backendEnv(), BACKEND_ENV);
      assert.equal(host.conf(), NGINX);
    });
  }
});

test("apply flushes the query log, reads its TTL back and drops the older copies, and a second apply succeeds", () => {
  withTempDir((dir) => {
    const host = server(dir);
    host.mark("old-logs", "query_log_0\nquery_log_1\n");
    const first = host.run("--apply");
    assert.equal(first.status, 0, first.stderr + first.stdout);
    const calls = host.calls();
    const order = [" up -d", "SYSTEM FLUSH LOGS", "name = 'query_log'", "DROP TABLE IF EXISTS system.query_log_0 SYNC", "nginx -s reload"].map((text) =>
      calls.indexOf(text),
    );
    assert.ok(order.every((at, index) => at >= 0 && at > (order[index - 1] ?? -1)), `${order}\n${calls}`);
    assert.ok(calls.includes("DROP TABLE IF EXISTS system.query_log_1 SYNC"));
    assert.doesNotMatch(calls, /DROP TABLE IF EXISTS system\.query_log SYNC/);

    writeFileSync(path.join(host.stub, "calls.log"), "");
    const second = host.run("--apply");
    assert.equal(second.status, 0, second.stderr);
    assert.match(host.calls(), /SYSTEM FLUSH LOGS/);
    assert.doesNotMatch(host.calls(), /DROP TABLE/);
  });
});

test("a failed nginx -t puts the shared file back and does not reload", () => {
  withTempDir((dir) => {
    const host = server(dir);
    host.mark("nginx-bad");
    const result = host.run("--apply");
    assert.notEqual(result.status, 0);
    assert.equal(host.conf(), NGINX);
    assert.doesNotMatch(host.calls(), /nginx -s reload/);
  });
});

test("close sign-up needs an account, sets the one line, recreates web and worker, and apply keeps it closed", () => {
  withTempDir((dir) => {
    const host = server(dir);
    assert.equal(host.run("--apply").status, 0);
    assert.match(host.secrets(), /^AUTH_DISABLE_SIGNUP=false$/m);

    const early = host.run("--close-sign-up");
    assert.notEqual(early.status, 0);
    assert.match(early.stderr, /nobody has signed up/);
    assert.match(host.secrets(), /^AUTH_DISABLE_SIGNUP=false$/m);

    host.mark("accounts", "2\n");
    writeFileSync(path.join(host.stub, "calls.log"), "");
    const before = host.secrets();
    const closed = host.run("--close-sign-up");
    assert.equal(closed.status, 0, closed.stderr);
    assert.match(closed.stdout, /WARNING: more than one account/);
    assert.equal(host.secrets(), before.replace("AUTH_DISABLE_SIGNUP=false\n", "") + "AUTH_DISABLE_SIGNUP=true\n");
    assert.match(host.calls(), / up -d axoflow-langfuse-web axoflow-langfuse-worker/);
    assert.equal(host.run("--apply").status, 0);
    assert.match(host.secrets(), /^AUTH_DISABLE_SIGNUP=true$/m);
    const again = host.run("--apply");
    assert.match(again.stdout, /Sign-up is closed/);
    assert.doesNotMatch(again.stdout, /sign up at|can sign up|--close-sign-up/i);
  });
});

// The web service is on the network that other apps share, where Compose names it by its service name. A lookup of a
// generic name could also be answered by another app's container.
test("every service has a name of its own, and Langfuse looks its stores up by those names", () => {
  const compose = read("deploy/langfuse.compose.yml");
  const services = compose.slice(compose.indexOf("\nservices:\n"), compose.indexOf("\nnetworks:\n"));
  const names = [...services.matchAll(/^  ([\w-]+):$/gm)].map((match) => match[1]);
  assert.deepEqual(names, ["web", "worker", "clickhouse", "postgres", "redis", "minio"].map((name) => `axoflow-langfuse-${name}`));
  const hosts = [...compose.matchAll(/(?:\/\/(?:[^/@\s"]*@)?|REDIS_HOST: ")([a-z][\w-]*)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(hosts)].sort(), ["clickhouse", "minio", "postgres", "redis"].map((name) => `axoflow-langfuse-${name}`));
  assert.doesNotMatch(compose, /aliases:|hostname:|links:/);
});

test("the Compose file, rendered with invented secrets, has the six limited services and one loopback port", () => {
  withTempDir((dir) => {
    for (const name of ["langfuse.compose.yml", "langfuse-clickhouse.xml"]) copyFileSync(path.join(deploy, name), path.join(dir, name));
    const names = ["POSTGRES_PASSWORD", "CLICKHOUSE_PASSWORD", "REDIS_PASSWORD", "MINIO_ROOT_PASSWORD", "SALT", "ENCRYPTION_KEY", "NEXTAUTH_SECRET", "LANGFUSE_INIT_ORG_ID", "LANGFUSE_INIT_PROJECT_ID", "LANGFUSE_INIT_PROJECT_PUBLIC_KEY", "LANGFUSE_INIT_PROJECT_SECRET_KEY"];
    writeFileSync(path.join(dir, "langfuse.env"), names.map((name) => `${name}=invented\n`).join(""));
    const rendered = spawnSync(
      "bash",
      ["-c", `set -e; source "$0"; source "$1"; axoflow_langfuse_load; AXOFLOW_DOCKER=docker; axoflow_langfuse_compose config --format json`, path.join(deploy, "backend-env.sh"), path.join(deploy, "langfuse-env.sh")],
      { encoding: "utf8", timeout: LIMIT_MS, env: { PATH: process.env.PATH, HOME: process.env.HOME, LF_DIR: dir } },
    );
    assert.equal(rendered.status, 0, rendered.stderr);
    const config = JSON.parse(rendered.stdout);
    const GiB = 1024 ** 3;
    const named = (name) => `axoflow-langfuse-${name}`;
    const limits = { web: [3, 2], worker: [3, 2], clickhouse: [6, 4], postgres: [2, 2], redis: [1, 1], minio: [1, 1] };
    assert.deepEqual(Object.keys(config.services).sort(), Object.keys(limits).map(named).sort());
    for (const [name, [memory, cpus]] of Object.entries(limits)) {
      const service = config.services[named(name)];
      assert.equal(Number(service.mem_limit), memory * GiB, name);
      assert.equal(Number(service.memswap_limit), memory * GiB, `${name}: no swap on top`);
      assert.equal(service.cpus, cpus, name);
      assert.equal(service.restart, "unless-stopped", name);
      assert.ok(service.security_opt.includes("no-new-privileges:true"), name);
      assert.deepEqual(service.logging.options, { "max-size": "10m", "max-file": "3" }, name);
      if (name === "web") {
        assert.equal(service.image, "axoflow-langfuse-web:4.105.0-llmops");
        assert.equal(service.pull_policy, "never");
        assert.deepEqual(service.ports.map((port) => [port.host_ip, port.published, port.target]), [["127.0.0.1", "8151", 3000]]);
        assert.deepEqual(Object.keys(service.networks).sort(), ["default", "nginx"]);
      } else {
        assert.match(service.image, /@sha256:[0-9a-f]{64}$/, name);
        assert.equal(service.ports, undefined, name);
        assert.deepEqual(Object.keys(service.networks), ["default"], name);
      }
    }
    for (const name of ["web", "worker"]) {
      const environment = config.services[named(name)].environment;
      assert.equal(environment.TELEMETRY_ENABLED, "false", name);
      assert.equal(environment.NEXTAUTH_URL, "https://cephilab.tail6bc98a.ts.net/llmops/api/auth", name);
      assert.match(environment.NODE_OPTIONS, /--max-old-space-size=2304/, name);
      assert.equal(environment.AUTH_DISABLE_SIGNUP, "false", name);
    }
    assert.equal(config.services[named("web")].environment.LANGFUSE_DEFAULT_ORG_ROLE, "OWNER");
    assert.match(config.services[named("redis")].command.join(" "), /maxmemory-policy noeviction/);
    const mounted = config.services[named("clickhouse")].volumes.find((volume) => volume.target === "/etc/clickhouse-server/config.d/axoflow.xml");
    assert.equal(path.basename(mounted?.source ?? ""), "langfuse-clickhouse.xml");
    assert.equal(config.networks.nginx.name, "forgejo_forgejo");
    for (const volume of Object.values(config.volumes)) assert.equal(volume.external, true);
    assert.doesNotMatch(rendered.stdout, /ai-gateway|AI_GATEWAY|axoflow-backend/);
  });
  const clickhouse = read("deploy/langfuse-clickhouse.xml");
  assert.match(clickhouse, /<query_log>\s*<ttl>event_date \+ INTERVAL 30 DAY DELETE<\/ttl>\s*<\/query_log>/);
  for (const table of ["trace_log", "text_log", "opentelemetry_span_log", "asynchronous_metric_log", "metric_log", "latency_log"]) {
    assert.ok(clickhouse.includes(`<${table} remove="1"/>`), table);
  }
});
