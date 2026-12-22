// Pack the dashboard prototype into a folder a static server can publish.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const environments = {
  dev: { httpPort: 8101, path: "/job-dev/" },
  prod: { httpPort: 8102, path: "/jobs/" },
};

export function packSite({ root, environment, commit, out }) {
  const target = environments[environment];
  if (!target) throw new Error(`unknown environment ${environment}`);
  if (!commit) throw new Error("commit is required");

  const source = path.join(root, "apps/dashboard/design/prototype");
  if (!existsSync(path.join(source, "index.html"))) {
    throw new Error("prototype index.html is missing");
  }

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(source, out, { recursive: true });
  writeFileSync(
    path.join(out, "release.json"),
    `${JSON.stringify({ environment, commit, site: "prototype" }, null, 2)}\n`,
  );
  return target;
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const args = Object.fromEntries(
    process.argv.slice(2).flatMap((arg, index, all) => (arg.startsWith("--") ? [[arg.slice(2), all[index + 1]]] : [])),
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
