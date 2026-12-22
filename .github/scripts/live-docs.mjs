// Points `docs/live`, the branch the public docs site is built from, at the release npm
// installs by default. .github/workflows/live-docs.yml runs it.
//
// The site used to be built from main, so between releases it described features npm did not
// have. npm's `latest` moves only when a maintainer approves a staged version, which no
// workflow sees, so this asks npm and does nothing when the branch already has that version.
//
// The branch holds a copy of the release's files without its workflows: GitHub does not let
// a workflow's token push workflow files, and none should run there. Each update is a new
// commit on top of the last, so no push is forced.
//
// Usage: live-docs.mjs [--ref <commit>]
//   --ref  Build from this commit instead of the release's tag: a docs fix made after the
//          release. Its package version must still be npm's latest.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LIVE = "docs/live";
const MANIFEST = "packages/vitest-native/package.json";
const REGISTRY = "https://registry.npmjs.org/vitest-native/latest";
const STABLE = /^\d+\.\d+\.\d+$/;

/**
 * Updates the branch in `cwd`'s `origin` to `latest`. Returns what it did: "current" when
 * the branch has that version already, or the commit it pushed.
 */
export function publishLiveDocs({ cwd, latest, ref = "" }) {
  if (!STABLE.test(latest)) throw new Error(`npm's latest is ${latest}, not a stable release.`);
  const git = (args, env = {}) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const versionAt = (commit) => JSON.parse(git(["show", `${commit}:${MANIFEST}`])).version;

  const listed = git(["ls-remote", "origin", `refs/heads/${LIVE}`]);
  let live = null;
  if (listed) {
    git(["fetch", "--no-tags", "--depth=1", "origin", `refs/heads/${LIVE}`]);
    live = git(["rev-parse", "FETCH_HEAD"]);
    if (!ref && versionAt(live) === latest) return "current";
  }

  // A release npm has but the repository has no tag for fails here, by name.
  const source = ref || `refs/tags/v${latest}`;
  git(["fetch", "--no-tags", "--depth=1", "origin", source]);
  const from = git(["rev-parse", "FETCH_HEAD^{commit}"]);
  const version = versionAt(from);
  if (version !== latest) throw new Error(`${source} is ${version}, but npm's latest is ${latest}.`);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "live-docs-"));
  try {
    const index = { GIT_INDEX_FILE: path.join(scratch, "index") };
    git(["read-tree", from], index);
    git(["rm", "-r", "-f", "-q", "--cached", "--ignore-unmatch", ".github/workflows"], index);
    const tree = git(["write-tree"], index);
    if (live && git(["rev-parse", `${live}^{tree}`]) === tree) return "current";
    const commit = git([
      "commit-tree",
      tree,
      ...(live ? ["-p", live] : []),
      "-m",
      `Docs for ${latest}, from ${from}`,
    ]);
    git(["push", "origin", `${commit}:refs/heads/${LIVE}`]);
    return commit;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--ref");
  const ref = at === -1 ? "" : (process.argv[at + 1] ?? "");
  const response = await fetch(REGISTRY, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${REGISTRY}: HTTP ${response.status}`);
  const { version } = await response.json();
  const did = publishLiveDocs({ cwd: process.cwd(), latest: version, ref });
  console.log(did === "current" ? `${LIVE} already has ${version}.` : `${LIVE} is now ${version} (${did}).`);
}
