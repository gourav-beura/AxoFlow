// Pack a static site folder: the React dashboard for `dev` and `prod`.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Must match SAMPLE_SETTING in apps/dashboard/src/api/config.ts.
const SAMPLE_SETTING = "samples";

export const environments = {
  dev: { httpPort: 8101, path: "/job-dev/", site: "dashboard" },
  prod: { httpPort: 8102, path: "/jobs/", site: "dashboard" },
};

function viteCli(root) {
  const candidates = [
    path.join(root, "apps/dashboard/node_modules/vite/bin/vite.js"),
    path.join(root, "node_modules/vite/bin/vite.js"),
  ];
  return candidates.find((file) => existsSync(file));
}

function packDashboard({ root, out, base }) {
  const viteJs = viteCli(root);
  if (!viteJs) {
    throw new Error("dashboard production build failed: vite is not installed");
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // The two sites have no API, so they always get the samples. The setting is set here, after the caller's environment,
  // so a caller's own value cannot turn it off.
  const result = spawnSync(
    process.execPath,
    [viteJs, "build", "--base", base, "--outDir", out, "--emptyOutDir"],
    {
      cwd: path.join(root, "apps/dashboard"),
      encoding: "utf8",
      env: { ...process.env, VITE_AXOFLOW_DATA: SAMPLE_SETTING },
    },
  );
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
    throw new Error(
      `dashboard production build failed${detail ? `: ${detail}` : ""}`,
    );
  }
}

function writeRelease({ out, environment, commit, site }) {
  writeFileSync(
    path.join(out, "release.json"),
    `${JSON.stringify({ environment, commit, site }, null, 2)}\n`,
  );
}

export function packSite({ root, environment, commit, out }) {
  const target = environments[environment];
  if (!target) throw new Error(`unknown environment ${environment}`);
  if (!commit) throw new Error("commit is required");

  packDashboard({ root, out, base: target.path });
  writeRelease({ out, environment, commit, site: target.site });
  return target;
}

const invoked =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const args = Object.fromEntries(
    process.argv
      .slice(2)
      .flatMap((arg, index, all) =>
        arg.startsWith("--") ? [[arg.slice(2), all[index + 1]]] : [],
      ),
  );
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const packed = packSite({
    root,
    environment: args.environment,
    commit: args.commit,
    out: path.resolve(args.out ?? "dist/site"),
  });
  console.log(`packed ${args.environment} for ${packed.path}`);
}
