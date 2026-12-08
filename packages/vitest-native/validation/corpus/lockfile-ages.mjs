// The release-age floor on a lockfile, before anything in it is installed. Runs inside the
// corpus container (container.sh), with the network on.
//
//   node lockfile-ages.mjs <pnpm-lock.yaml> <exemptions file> <exemptions key>
//
// A frozen install resolves nothing, so the package manager's own floor never looks at
// the lockfile's packages; this does. Every registry package the lockfile resolves must
// have been published at least RELEASE_AGE_DAYS before now (scripts/release-age.mjs).
// The packages the app exempts from its own floor (the list under <exemptions key> in
// <exemptions file>, such as pnpm-workspace.yaml's exclusions) are listed by name, since
// they are the ones the app's own install would not have held back. Each pattern is
// expanded against the lockfile, so a scope pattern checks every package it matches.
// Exits 1 when a package is under the floor or has no publish time, and 2 when the
// registry cannot be read.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { RELEASE_AGE_DAYS } from "../../scripts/release-age.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The packages a pnpm lockfile resolves: registry ones as name@version, and the rest. */
export function lockedPackages(text) {
  const registry = new Set();
  const other = new Set();
  let inPackages = false;
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) inPackages = /^packages:\s*$/.test(line);
    if (!inPackages) continue;
    const m = /^ {2}'?((?:@[^/\s']+\/)?[^@\s']+)@([^\s']+?)'?:\s*$/.exec(line);
    if (!m) continue;
    if (/^\d+\.\d+\.\d+[\w.+-]*$/.test(m[2])) registry.add(`${m[1]}@${m[2]}`);
    else other.add(`${m[1]}@${m[2]}`);
  }
  return { registry: [...registry].sort(), other: [...other].sort() };
}

/** A YAML list under a top-level `key:` (dash items), quotes stripped. */
export function yamlList(text, key) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trimEnd() === `${key}:`);
  if (start < 0) return [];
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const m = /^\s*-\s*['"]?([^'"#\s]+)['"]?/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

/** The name in name@version, scoped or not. */
const nameOf = (pkg) => pkg.slice(0, pkg.lastIndexOf("@"));

/** Whether name@version matches an exemption: a name, a `*` glob, or an exact name@version. */
export function matches(pkg, pattern) {
  if (pattern.includes("@", 1)) return pkg === pattern;
  const parts = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, "\\$&"));
  return new RegExp(`^${parts.join(".*")}$`).test(nameOf(pkg));
}

/**
 * The packages under the floor at `now`: no publish time, or published less than
 * `floorDays` before it. `published` maps name@version to an ISO time.
 */
export function underFloor(packages, published, now, floorDays = RELEASE_AGE_DAYS) {
  return packages.filter((pkg) => {
    const time = Date.parse(published.get(pkg) ?? "");
    return !(now - time >= floorDays * DAY_MS);
  });
}

/** Each name's publish times from the registry, a few names at a time. */
async function publishTimes(packages) {
  const names = [...new Set(packages.map(nameOf))];
  const published = new Map();
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const name = names[next++];
      const url = `https://registry.npmjs.org/${name.replaceAll("/", "%2F")}`;
      let doc;
      for (let attempt = 1; !doc; attempt++) {
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          doc = await res.json();
        } catch (error) {
          if (attempt === 3) throw new Error(`${url}: ${error.message}`, { cause: error });
        }
      }
      for (const [version, time] of Object.entries(doc.time ?? {}))
        published.set(`${name}@${version}`, time);
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  return published;
}

async function main([lockfile, exemptionsFile, key]) {
  if (!lockfile || !exemptionsFile || !key) {
    console.error("usage: lockfile-ages.mjs <pnpm-lock.yaml> <exemptions file> <exemptions key>");
    return 2;
  }
  const { registry, other } = lockedPackages(fs.readFileSync(lockfile, "utf8"));
  const patterns = fs.existsSync(exemptionsFile)
    ? yamlList(fs.readFileSync(exemptionsFile, "utf8"), key)
    : [];
  const exempt = registry.filter((pkg) => patterns.some((pattern) => matches(pkg, pattern)));
  // A lockfile this parser reads as almost empty is a format it does not know.
  if (registry.length < 10) {
    console.error(`${lockfile}: only ${registry.length} registry packages found`);
    return 2;
  }
  let published;
  try {
    published = await publishTimes(registry);
  } catch (error) {
    console.error(`could not read the registry: ${error.message}`);
    return 2;
  }
  const now = Date.now();
  const under = underFloor(registry, published, now);
  console.log(
    `${registry.length} registry packages checked against the ${RELEASE_AGE_DAYS}-day floor; ` +
      `${other.length} from elsewhere, pinned by the lockfile: ${other.join(", ") || "none"}`,
  );
  console.log(`${patterns.length} exemption pattern(s) in ${key}, ${exempt.length} package(s):`);
  for (const pkg of exempt) console.log(`  ${pkg}: ${published.get(pkg) ?? "no publish time"}`);
  for (const pkg of under)
    console.log(`UNDER ${pkg}: ${published.get(pkg) ?? "no publish time"}`);
  console.log(under.length ? `STOP: ${under.length} under the floor` : "OK");
  return under.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await main(process.argv.slice(2));
