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

/** A step's `name: value` field, trimmed, or undefined. */
const field = (step: string, name: string) =>
  step.match(new RegExp(`^\\s*(?:- )?${name}:\\s*(.+)$`, "m"))?.[1].trim();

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
    // A workflow with cache-mode: none may only try a save, to show it refused (corpus.yml).
    const saves = workflowFiles()
      .filter(([, text]) => !/^cache-mode:\s*none\s*$/m.test(text))
      .flatMap(([file, text]) =>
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

  it("are only tried, never relied on, in a workflow with no cache access", () => {
    const tried = workflowFiles()
      .filter(([, text]) => /^cache-mode:\s*none\s*$/m.test(text))
      .flatMap(([file, text]) =>
        steps(text)
          .filter((step) => /uses:\s*actions\/cache\/(save|restore)@/.test(step))
          .map((step) => [file, field(step, "continue-on-error"), field(step, "key")]),
      );
    expect(tried).toEqual([
      [
        ".github/workflows/corpus.yml",
        "true",
        "corpus-cache-probe-${{ github.run_id }}-${{ github.run_attempt }}",
      ],
    ]);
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
      const hashed = key.match(/-src-\$\{\{ hashFiles\(([^)]*)\) \}\}$/)?.[1].split(/,\s*/);
      expect(hashed, file).toEqual(
        expect.arrayContaining([
          "'bun.lock'",
          "'packages/vitest-native/package.json'",
          "'packages/vitest-native/src/**'",
        ]),
      );
      // The fallback is the same job's latest entry, never another job's.
      const prefix = key.slice(0, key.indexOf("${{ hashFiles"));
      expect(read(file)).toContain(`restore-keys: ${prefix}\n`);
    }
    expect(keys.find(([file]) => file.endsWith("action.yml"))?.[1]).toContain(
      "-${{ inputs.cache-scope }}-src-",
    );
    // Without a scope every such job would share one key, so a job without one skips the
    // transform cache: no restore, and an empty key that save-caches does not save.
    const restore = steps(code(read(".github/actions/setup/action.yml"))).find((step) =>
      step.includes("id: transform-cache"),
    );
    expect(restore && field(restore, "if")).toMatch(/\binputs\.cache-scope != ''/);
    const save = steps(code(read(".github/actions/save-caches/action.yml"))).find((step) =>
      step.includes("env.VN_TRANSFORM_CACHE_KEY }}"),
    );
    expect(save && field(save, "if")).toContain("env.VN_TRANSFORM_CACHE_KEY != ''");
  });

  // The jobs whose tests never write packages/vitest-native/node_modules/.cache/vitest-native,
  // so they pass no scope and skip the transform cache. The config-axis probes run in a
  // workspace under the temp directory (validation/config-axes/run.mjs).
  const UNSCOPED = [".github/workflows/config-axis-matrix.yml cell"];

  it("give every job that uses setup its own scope, and save at its end", () => {
    const callers = setupJobs();
    expect(callers.length).toBeGreaterThanOrEqual(10);
    const scopes = new Map<string, string>();
    const unscoped: string[] = [];
    for (const [file, id, job] of callers) {
      const where = `${file} ${id}`;
      const scope = job.match(
        /uses: \.\/\.github\/actions\/setup\n\s+with:\n(?:\s+[\w-]+:.*\n)*?\s+cache-scope:\s*(.+)/,
      )?.[1];
      if (scope) {
        expect(scopes.get(scope), `${where} shares its scope`).toBeUndefined();
        scopes.set(scope, where);
      } else unscoped.push(where);
      expect(steps(job).at(-1)?.trim(), where).toBe("- uses: ./.github/actions/save-caches");
    }
    // A job that fills the cache and loses its scope stops restoring and saving it, with
    // CI still green; only the jobs named above may have none, and each still exists.
    expect(unscoped).toEqual(UNSCOPED);
  });

  // A save under a key or path its restore never looks up makes an entry no run hits: a
  // cache's version includes its path, and a restore matches only its own key or prefix.
  it("save each cache under the key and path setup restored it from", () => {
    const setupSteps = steps(code(read(".github/actions/setup/action.yml")));
    const restores = new Map(
      setupSteps
        .filter((step) => /uses:\s*actions\/cache\/restore@/.test(step))
        .map((step) => [field(step, "id"), field(step, "path")]),
    );
    expect(restores.size).toBe(2);
    // setup hands each restore's outputs to save-caches through $GITHUB_ENV: an exported
    // variable is set from a shell variable, which the step's env sets from an expression.
    const exported = new Map<string, string>();
    for (const step of setupSteps) {
      const env = new Map(
        [...step.matchAll(/^\s+(\w+):\s*(\$\{\{.+\}\})\s*$/gm)].map((m) => [m[1], m[2]]),
      );
      for (const m of step.matchAll(/^\s*(?:echo "?)?(\w+)=\$(\w+)"?\s*$/gm))
        if (env.has(m[2])) exported.set(m[1], env.get(m[2])!);
    }
    const resolve = (value = "") =>
      value.replace(/\$\{\{ env\.(\w+) \}\}/, (whole, name) => exported.get(name) ?? whole);
    const saves = steps(code(read(".github/actions/save-caches/action.yml"))).filter((step) =>
      /uses:\s*actions\/cache\/save@/.test(step),
    );
    const saved = saves.map((step) => {
      const id = resolve(field(step, "key")).match(
        /^\$\{\{ steps\.([\w-]+)\.outputs\.cache-primary-key \}\}$/,
      )?.[1];
      expect(restores.has(id), `${field(step, "name")} saves a key no restore made`).toBe(true);
      expect(resolve(field(step, "path")), field(step, "name")).toBe(restores.get(id));
      // An exact hit is already saved; saving it again fails to reserve the key.
      const hit = field(step, "if")?.match(/env\.(\w+) != 'true'/)?.[1] ?? "";
      expect(resolve(`\${{ env.${hit} }}`), field(step, "name")).toBe(
        `\${{ steps.${id}.outputs.cache-hit }}`,
      );
      return id;
    });
    expect(saved.sort()).toEqual([...restores.keys()].sort());
  });
});

// The external app observation runs third-party install scripts and tests on the runner,
// so it can neither touch this repository's caches nor hold a write token (#991).
describe("External app observations", () => {
  const workflow = code(read(".github/workflows/bakeoff-ratchet.yml"));
  const all = jobs(workflow);
  const appJobs = all.filter(([, job]) => /^\s+run:.*\/bakeoff-ratchet\.mjs/m.test(job));
  const issueJobs = all.filter(([, job]) => /^\s+issues:\s*write\s*$/m.test(job));

  it("runs the apps in a job with no cache access and a read-only token", () => {
    expect(appJobs.map(([id]) => id)).toEqual(["ratchet"]);
    const [, job] = appJobs[0];
    expect(workflow.match(/^cache-mode:\s*(\S+)\s*$/m)?.[1]).toBe("none");
    expect(job).not.toMatch(/^\s+cache-mode:/m);
    expect(job.match(/^ {4}permissions:\n((?: {6}.*\n)+)/m)?.[1].trim()).toBe("contents: read");
  });

  it("tracks the issue in its own job that runs no app code", () => {
    expect(issueJobs.length).toBe(1);
    const [id, job] = issueJobs[0];
    expect(id).not.toBe("ratchet");
    expect(job).toMatch(/^ {4}needs:\s*ratchet\s*$/m);
    // Only pinned github-script steps: no checkout, no run step, no setup.
    const used = steps(job).map((step) => field(step, "uses") ?? field(step, "run"));
    expect(used.length).toBe(2);
    for (const uses of used) expect(uses).toMatch(/^actions\/github-script@[0-9a-f]{40}\b/);
  });

  it("tracks the issue whether the apps passed or failed", () => {
    const [, job] = issueJobs[0];
    // Without a status check function, `if` gets an implicit success() and skips this job
    // whenever ratchet fails.
    const condition = job.match(/^ {4}if:\s*(.+)$/m)?.[1] ?? "";
    expect(condition).toContain("!cancelled()");
    expect(condition).toContain("needs.ratchet.result == 'failure'");
    expect(condition).toContain("needs.ratchet.result == 'success'");
    const create = steps(job).filter((step) => /issues\.create\(/.test(step));
    const close = steps(job).filter((step) => /state:\s*'closed'/.test(step));
    expect(create.map((step) => field(step, "if"))).toEqual(["needs.ratchet.result == 'failure'"]);
    expect(close.map((step) => field(step, "if"))).toEqual(["needs.ratchet.result == 'success'"]);
  });
});
