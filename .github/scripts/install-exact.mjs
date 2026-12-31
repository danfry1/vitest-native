// Installs releases into packages/vitest-native for a job that tests them, and fails
// unless exactly those are installed. Plain `bun add` can keep another version without a
// word: a range keeps the locked version it admits, and an entry in the root
// package.json's `overrides` wins over any version asked for.
//
//   node .github/scripts/install-exact.mjs [bun add flags] <name>@<version>…
//
// A version can be exact, a dist-tag (`latest`), or a range (`0.86`): the newest release in
// it that is as old as bunfig's minimumReleaseAge. Every workflow step that
// moves this package's own dependencies goes through this.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exactSpec } from "./latest-supported.mjs";

/** `name@version`, split at the version's `@`. */
export function splitSpec(spec) {
  const at = spec.indexOf("@", 1);
  if (at < 0) throw new Error(`"${spec}" names no version`);
  return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

/** `manifest` with each override of an installed package moved to its version. */
export function withOverrides(manifest, wanted) {
  const overrides = { ...manifest.overrides };
  for (const { name, version } of wanted) if (name in overrides) overrides[name] = version;
  return { ...manifest, overrides };
}

/** One line per package whose `installed` version is not the wanted one. */
export function mismatches(wanted, installed) {
  return wanted
    .filter(({ name, version }) => installed(name) !== version)
    .map(({ name, version }) => `${name} is ${installed(name)}, not ${version}`);
}

function main(args) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const flags = args.filter((arg) => arg.startsWith("-"));
  const wanted = args
    .filter((arg) => !arg.startsWith("-"))
    .map(splitSpec)
    .map(({ name, version }) => {
      if (/^\d+\.\d+\.\d+/.test(version)) return { name, version };
      if (!/^[a-z]+$/.test(version)) return splitSpec(exactSpec(`${name}@${version}`));
      const view = ["view", `${name}@${version}`, "version"];
      return { name, version: execFileSync("npm", view, { encoding: "utf8" }).trim() };
    });
  if (wanted.length === 0) throw new Error("no package to install");
  const manifest = path.join(root, "package.json");
  const moved = withOverrides(JSON.parse(fs.readFileSync(manifest, "utf8")), wanted);
  fs.writeFileSync(manifest, `${JSON.stringify(moved, null, 2)}\n`);
  const specs = wanted.map(({ name, version }) => `${name}@${version}`);
  console.log(`Installing: ${specs.join(" ")}`);
  const cwd = path.join(root, "packages/vitest-native");
  execFileSync("bun", ["add", "-d", "--exact", ...specs, ...flags, "--cwd", cwd], {
    cwd: root,
    stdio: "inherit",
  });
  const installed = (name) =>
    JSON.parse(fs.readFileSync(path.join(cwd, "node_modules", name, "package.json"), "utf8"))
      .version;
  const wrong = mismatches(wanted, installed);
  for (const line of wrong) console.error(`::error::${line}`);
  if (wrong.length > 0) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
