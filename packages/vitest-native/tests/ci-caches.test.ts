/**
 * CI's caches refresh and stay main's (#971). The transform cache was keyed on bun.lock
 * alone, which stopped changing, so every run hit its key and none saved, while the
 * registry inside, keyed by package version, no longer hit. All Node 22 Linux jobs shared
 * one key and kept a 1 MB entry from a short job. Pull requests saved their own caches
 * too (Dependabot's bun caches, about 1 GB each and used once), and the repository's
 * store reached its 10 GB limit, pushing main's entries toward eviction.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

/** The text without YAML comment lines, so a comment never decides anything below. */
const code = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

/** Every workflow and local action, as [repository path, text without comments]. */
function workflowFiles(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (/\.ya?ml$/.test(entry.name)) out.push([rel, code(read(rel))]);
    }
  };
  walk(".github/workflows");
  walk(".github/actions");
  return out;
}

/** A workflow's jobs, as [job id, text]. */
function jobs(text: string): [string, string][] {
  const lines = text.split("\n");
  const starts: number[] = [];
  let inJobs = false;
  lines.forEach((line, i) => {
    if (/^jobs:\s*$/.test(line)) inJobs = true;
    else if (/^\S/.test(line)) inJobs = false;
    else if (inJobs && /^ {2}[\w-]+:\s*$/.test(line)) starts.push(i);
  });
  return starts.map((start, j) => [
    lines[start].trim().slice(0, -1),
    lines.slice(start, starts[j + 1] ?? lines.length).join("\n"),
  ]);
}

/** A job's or action's steps, each as its text from its `- ` line. */
const steps = (text: string) => text.split(/\n(?= {4,6}- )/).slice(1);

/** The jobs that start from the setup action, as [file, job id, text]. */
function setupJobs(): [string, string, string][] {
  return workflowFiles()
    .filter(([file]) => file.startsWith(".github/workflows/"))
    .flatMap(([file, text]) =>
      jobs(text)
        .filter(([, job]) => job.includes("uses: ./.github/actions/setup\n"))
        .map(([id, job]): [string, string, string] => [file, id, job]),
    );
}

const SOURCE_HASH =
  "hashFiles('bun.lock', 'packages/vitest-native/package.json', 'packages/vitest-native/src/**')";

describe("CI caches", () => {
  it("are restored and saved by separate steps, never by the combined action", () => {
    const files = workflowFiles();
    expect(files.length).toBeGreaterThan(10);
    const combined = files.flatMap(([file, text]) =>
      [...text.matchAll(/uses:\s*actions\/cache@\S+/g)].map((m) => `${file}: ${m[0]}`),
    );
    expect(combined).toEqual([]);
  });

  it("are saved only on main", () => {
    const saves = workflowFiles().flatMap(([file, text]) =>
      steps(text)
        .filter((step) => /uses:\s*actions\/cache\/save@/.test(step))
        .map((step) => [file, step.match(/^\s*if:\s*(.+)$/m)?.[1] ?? ""] as const),
    );
    // Two in save-caches and two in the RN matrix.
    expect(saves.length).toBeGreaterThanOrEqual(4);
    const unguarded = saves.filter(
      ([, cond]) => !cond.startsWith("github.ref == 'refs/heads/main' &&"),
    );
    expect(unguarded).toEqual([]);
  });

  it("key the transform cache on the package's version and source, per job", () => {
    const keys = workflowFiles().flatMap(([file, text]) =>
      [...text.matchAll(/^\s*key:\s*(vn-transform-.*)$/gm)].map((m) => [file, m[1]] as const),
    );
    expect(keys.map(([file]) => file).sort()).toEqual([
      ".github/actions/setup/action.yml",
      ".github/workflows/native-rn-matrix.yml",
    ]);
    for (const [file, key] of keys) {
      expect(key, file).toContain(`-src-\${{ ${SOURCE_HASH} }}`);
      // The fallback is the same job's latest entry, never another job's.
      const prefix = key.slice(0, key.indexOf("${{ hashFiles"));
      expect(read(file)).toContain(`restore-keys: ${prefix}\n`);
    }
    const setup = code(read(".github/actions/setup/action.yml"));
    expect(keys.find(([file]) => file.endsWith("action.yml"))?.[1]).toContain(
      "-${{ inputs.cache-scope }}-src-",
    );
    expect(setup).toMatch(/ {2}cache-scope:\n(?: {4}.*\n)*? {4}required: true\n/);
  });

  it("give every job that uses setup its own scope, and save at its end", () => {
    const callers = setupJobs();
    expect(callers.length).toBeGreaterThanOrEqual(10);
    const scopes = new Map<string, string>();
    for (const [file, id, job] of callers) {
      const where = `${file} ${id}`;
      const scope = job.match(
        /uses: \.\/\.github\/actions\/setup\n\s+with:\n(?:\s+[\w-]+:.*\n)*?\s+cache-scope:\s*(.+)/,
      )?.[1];
      expect(scope, where).toBeTruthy();
      // A matrix job's cells fill different caches, so its scope names the cell.
      if (/^ {4}strategy:/m.test(job)) expect(scope, where).toMatch(/matrix\.|strategy\.job-index/);
      expect(scopes.get(scope!), `${where} shares its scope`).toBeUndefined();
      scopes.set(scope!, where);
      expect(steps(job).at(-1)?.trim(), where).toBe("- uses: ./.github/actions/save-caches");
    }
  });

  it("save the keys setup restored, skipping an exact hit", () => {
    const setup = code(read(".github/actions/setup/action.yml"));
    const save = code(read(".github/actions/save-caches/action.yml"));
    for (const name of ["BUN_CACHE", "TRANSFORM_CACHE"]) {
      expect(setup).toContain(`echo "VN_${name}_KEY=`);
      expect(setup).toContain(`echo "VN_${name}_HIT=`);
      expect(save).toContain(`key: \${{ env.VN_${name}_KEY }}`);
      expect(save).toContain(`env.VN_${name}_HIT != 'true'`);
    }
    // The saved path is the restored one: a cache's version includes its path.
    expect(setup).toContain("path: packages/vitest-native/node_modules/.cache/vitest-native\n");
    expect(save).toContain("path: packages/vitest-native/node_modules/.cache/vitest-native\n");
    expect(setup).toContain(`echo "VN_BUN_CACHE_PATH=`);
    expect(save).toContain("path: ${{ env.VN_BUN_CACHE_PATH }}");
  });
});
