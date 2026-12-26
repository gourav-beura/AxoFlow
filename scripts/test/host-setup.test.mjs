// deploy/host-setup.sh on a temporary folder, with stubs for docker, curl, tailscale and sleep that record their calls.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withTempDir } from "./temp.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(repo, "deploy/host-setup.sh");
const snippet = readFileSync(path.join(repo, "deploy/forgejo-locations.conf"), "utf8");
const TARGET = "https://cephilab.tail6bc98a.ts.net:8446/";
const JOB_DEV = "https://cephilab.tail6bc98a.ts.net/job-dev/";

const proxy = (name) => `        proxy_pass http://axoflow-${name}:80/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $fwd_proto;
`;
const site = (route, name) => `    location = /${route} {
        absolute_redirect off;
        return 301 /${route}/;
    }

    location /${route}/ {
${proxy(name)}    }
`;
// What the repo installed before /job-dev/ became a redirect, in both versions of the comment.
const COMMENTS = [
  "    # AxoFlow. Trailing slash matters: the prototype loads assets with relative URLs.\n",
  "    # AxoFlow. Trailing slash matters: /job-dev and /jobs redirect to the slashed paths.\n" +
    "    # Both React packs use absolute asset URLs under their prefix; these locations still strip that prefix.\n",
];
const OLD_DEV = site("job-dev", "dev");
const JOBS = site("jobs", "prod");
const server = (body) => `server {\n    listen 80;\n    location /git/ {\n        proxy_pass http://forgejo:3000/;\n    }\n${body}}\n`;
const oldFile = (comment) => server(`\n${comment}${OLD_DEV}\n${JOBS}`);

// Lines that are AxoFlow's own /job-dev locations, or its comment, are what a move may change.
const newDev = snippet.slice(snippet.indexOf("    location = /job-dev {"), snippet.indexOf("    location = /jobs {")).trimEnd() + "\n";
const newComment = snippet.slice(0, snippet.indexOf("    location = /job-dev {"));

function fixture(dir, conf, { containers = ["axoflow-dev"], curlAnswer = `302 ${TARGET}`, nginxStatus = 0, reloadStatus = 0 } = {}) {
  const root = path.join(dir, "root");
  const bin = path.join(dir, "bin");
  const log = path.join(dir, "calls.log");
  const nginxConf = path.join(dir, "forgejo.conf");
  const running = path.join(dir, "containers");
  mkdirSync(path.join(root, "dev/backend"), { recursive: true });
  mkdirSync(path.join(root, "dev/site"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(path.join(root, "dev/backend/backend.env"), "SECRET=kept\n");
  writeFileSync(path.join(root, "dev/site/index.html"), "old sample site\n");
  writeFileSync(nginxConf, conf);
  writeFileSync(log, "");
  writeFileSync(running, containers.map((name) => `${name}\n`).join(""));
  // What the nginx file and its backup held when nginx was asked to test and to reload.
  const snapshot = (name) =>
    `cp "${nginxConf}" "${dir}/${name}.conf"; cp "${nginxConf}.bak.axoflow-job-dev" "${dir}/${name}.backup" 2>/dev/null || true`;
  const stubs = {
    docker: `echo "docker $*" >>"${log}"
case "$*" in
  "exec forgejo-nginx nginx -t") ${snapshot("test")}; exit ${nginxStatus} ;;
  "exec forgejo-nginx nginx -s reload") ${snapshot("reload")}; exit ${reloadStatus} ;;
  "ps "*) grep -x axoflow-dev "${running}" || true ;;
  "rm -f "*) grep -vx "\${@: -1}" "${running}" >"${running}.new" || true; mv "${running}.new" "${running}" ;;
esac`,
    curl: `echo "curl $*" >>"${log}"
if [[ "$*" == *job-dev* ]]; then printf '%s' "${curlAnswer}"; fi`,
    tailscale: `echo "tailscale $*" >>"${log}"`,
    sleep: `echo "sleep $*" >>"${log}"`,
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  const run = () =>
    spawnSync("bash", [script], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, AXOFLOW_ROOT: root, AXOFLOW_NGINX_CONF: nginxConf },
    });
  return {
    root,
    run,
    nginxConf,
    conf: () => readFileSync(nginxConf, "utf8"),
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    clear: () => writeFileSync(log, ""),
    running: () => readFileSync(running, "utf8").split("\n").filter(Boolean),
    backups: () => readdirSync(dir).filter((name) => name.startsWith("forgejo.conf.bak")).sort(),
    backup: (name) => readFileSync(path.join(dir, name), "utf8"),
    seenAt: (step) => ({
      conf: readFileSync(path.join(dir, `${step}.conf`), "utf8"),
      backup: existsSync(path.join(dir, `${step}.backup`)) ? readFileSync(path.join(dir, `${step}.backup`), "utf8") : null,
    }),
  };
}

const at = (calls, text) => calls.findIndex((call) => call.includes(text));

test("a server with the sample site is moved: backup, nginx -t, reload, check, then the container is removed", () => {
  for (const comment of COMMENTS) {
    withTempDir((dir) => {
      const before = oldFile(comment);
      const host = fixture(dir, before);
      const result = host.run();
      assert.equal(result.status, 0, result.stderr);
      // Only the /job-dev locations and AxoFlow's comment changed.
      assert.equal(host.conf(), before.replace(comment + OLD_DEV, newComment + newDev));
      assert.doesNotMatch(host.conf(), /axoflow-dev/);
      assert.deepEqual(host.backups(), ["forgejo.conf.bak.axoflow-job-dev"]);
      assert.equal(host.backup(host.backups()[0]), before);
      // Step 1 is done before step 2: nginx tests and reloads the new file, and the backup is already there.
      for (const step of ["test", "reload"]) assert.deepEqual(host.seenAt(step), { conf: host.conf(), backup: before }, step);

      const calls = host.calls();
      const order = ["nginx -t", "nginx -s reload", `curl`, "docker rm -f axoflow-dev"].map((text, index) =>
        index === 2 ? calls.findIndex((call) => call.startsWith("curl ") && call.includes(JOB_DEV)) : at(calls, text),
      );
      assert.ok(order.every((position) => position >= 0), calls.join("\n"));
      assert.deepEqual(order, [...order].sort((a, b) => a - b), calls.join("\n"));
      assert.doesNotMatch(calls[order[2]], /(^| )(-L|--location)( |$)/, "the redirect is not followed");
      assert.deepEqual(host.running(), []);
      // No Tailscale command names 443, 8444 or 8446, and the dev folder's files stay.
      for (const call of calls.filter((line) => line.startsWith("tailscale "))) assert.doesNotMatch(call, /\b(443|8444|8446)\b/);
      assert.ok(!calls.some((call) => /axoflow-(backend|db)-dev/.test(call)));
      assert.equal(readFileSync(path.join(host.root, "dev/backend/backend.env"), "utf8"), "SECRET=kept\n");
      assert.equal(readFileSync(path.join(host.root, "dev/site/index.html"), "utf8"), "old sample site\n");
      assert.ok(!calls.some((call) => call.includes("compose -p axoflow-dev")), "the dev site is not started");
    });
  }
});

test("a second run keeps the nginx file and the backup, and does not fail without the container", () => {
  withTempDir((dir) => {
    const host = fixture(dir, oldFile(COMMENTS[1]));
    assert.equal(host.run().status, 0);
    const moved = host.conf();
    host.clear();
    const again = host.run();
    assert.equal(again.status, 0, again.stderr);
    assert.equal(host.conf(), moved);
    assert.deepEqual(host.backups(), ["forgejo.conf.bak.axoflow-job-dev"]);
    assert.equal(host.backup(host.backups()[0]), oldFile(COMMENTS[1]));
    assert.ok(!host.calls().some((call) => call.startsWith("docker rm")));
  });
});

test("an older backup is never overwritten", () => {
  withTempDir((dir) => {
    const host = fixture(dir, oldFile(COMMENTS[1]));
    writeFileSync(`${host.nginxConf}.bak.axoflow-job-dev`, "an earlier file\n");
    assert.equal(host.run().status, 0);
    const [first, second] = host.backups();
    assert.equal(host.backup(first), "an earlier file\n");
    assert.equal(host.backup(second), oldFile(COMMENTS[1]));
  });
});

test("a new server gets the redirect and the /jobs locations, and nothing for the dev site", () => {
  withTempDir((dir) => {
    const host = fixture(dir, server(""), { containers: [] });
    const result = host.run();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(host.conf().includes(snippet), host.conf());
    assert.ok(host.conf().startsWith(server("").trimEnd().slice(0, -1)));
    assert.ok(existsSync(path.join(host.root, "prod/compose.yml")));
    assert.ok(!existsSync(path.join(host.root, "dev/compose.yml")));
    assert.ok(!existsSync(path.join(host.root, "dev/nginx.conf")));
    assert.ok(host.calls().some((call) => call.includes("compose -p axoflow-prod")));
    assert.ok(!host.calls().some((call) => call.includes("compose -p axoflow-dev") || call.startsWith("docker rm")));
  });
});

test("an edited /job-dev location stops the script before it changes anything", () => {
  const edited = [
    oldFile(COMMENTS[1]).replace("return 301 /job-dev/;", "return 302 /job-dev/;"),
    oldFile(COMMENTS[1]).replace(JOBS, `    location /job-dev/assets/ {\n        expires 1d;\n    }\n\n${JOBS}`),
    server("    location ^~ /job-dev/ {\n        return 404;\n    }\n"),
  ];
  for (const conf of edited) {
    withTempDir((dir) => {
      const host = fixture(dir, conf);
      const result = host.run();
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /by hand/);
      assert.equal(host.conf(), conf);
      assert.deepEqual(host.backups(), []);
      assert.deepEqual(host.calls(), []);
      assert.ok(!existsSync(path.join(host.root, "bin")));
    });
  }
});

test("a failed nginx -t puts the file back, does not reload and keeps the container", () => {
  withTempDir((dir) => {
    const before = oldFile(COMMENTS[1]);
    const host = fixture(dir, before, { nginxStatus: 1 });
    const result = host.run();
    assert.notEqual(result.status, 0);
    assert.equal(host.conf(), before);
    assert.ok(!host.calls().some((call) => call.includes("reload") || call.startsWith("docker rm") || call.startsWith("tailscale")));
    assert.deepEqual(host.running(), ["axoflow-dev"]);
  });
});

test("a failed reload keeps the container", () => {
  withTempDir((dir) => {
    const host = fixture(dir, oldFile(COMMENTS[1]), { reloadStatus: 1 });
    assert.notEqual(host.run().status, 0);
    assert.ok(!host.calls().some((call) => call.includes("job-dev") || call.startsWith("docker rm")));
  });
});

test("a failed redirect check keeps the container, says what it got and names the backup, also on a second run", () => {
  for (const curlAnswer of ["200 ", "302 https://cephilab.tail6bc98a.ts.net:8444/", "301 https://cephilab.tail6bc98a.ts.net/job-dev/"]) {
    withTempDir((dir) => {
      const host = fixture(dir, oldFile(COMMENTS[1]), { curlAnswer });
      for (let run = 0; run < 2; run += 1) {
        host.clear();
        const result = host.run();
        assert.notEqual(result.status, 0);
        assert.ok(result.stderr.includes(curlAnswer), result.stderr);
        assert.match(result.stderr, /forgejo\.conf\.bak\.axoflow-job-dev/);
        assert.ok(host.calls().filter((call) => call.includes(JOB_DEV)).length > 1, "it tries more than once");
        assert.ok(!host.calls().some((call) => call.startsWith("docker rm") || call.startsWith("tailscale")));
        assert.deepEqual(host.running(), ["axoflow-dev"]);
      }
    });
  }
});
