/**
 * The corpus compare workflow (corpus.yml) runs a real app's install scripts and tests,
 * so the app's code is kept in a hardened container and everything it writes is read
 * back as data. These tests pin the workflow's shape, the container flags, and the pure
 * logic the runner applies to the app's output: the input checks, the tar copy-out
 * filter, the verdict classes, the lockfile age check and the summary's escaping.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyFault,
  bucketDifferences,
  differentDependencies,
  escapeText,
  judgeBuild,
  parseRef,
  readTar,
  relativeName,
  renderSummary,
  resolveRef,
  runClass,
} from "../validation/corpus/corpus.mjs";
import {
  lockedPackages,
  matches,
  underFloor,
  yamlList,
} from "../validation/corpus/lockfile-ages.mjs";

const packageRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(packageRoot, "../..");
const corpus = path.join(packageRoot, "validation/corpus");
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

/** Text without YAML or shell comment lines. */
const code = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

const workflow = code(read(".github/workflows/corpus.yml"));
const hostScript = code(read("packages/vitest-native/validation/corpus/host.sh"));
const containerScript = code(read("packages/vitest-native/validation/corpus/container.sh"));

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

/** A job's steps, each as its text from its `- ` line. */
const steps = (text: string) => text.split(/\n(?= {6}- )/).slice(1);

describe("corpus.yml", () => {
  const all = new Map(jobs(workflow));

  it("starts only by hand", () => {
    const on = workflow.match(/^on:\n((?: .*\n|\n)+?)(?=^\S)/m)?.[1] ?? "";
    expect(on.match(/^ {2}([\w-]+):/gm)).toEqual(["  workflow_dispatch:"]);
    expect(workflow).not.toMatch(/pull_request|schedule:|workflow_run|push:/);
  });

  it("gives no job cache access, secrets or a stored git credential", () => {
    expect(workflow.match(/^cache-mode:\s*(\S+)\s*$/m)?.[1]).toBe("none");
    expect(workflow).not.toMatch(/^ +cache-mode:/m);
    expect(workflow).not.toMatch(/secrets\./);
    const checkouts = workflow.split("uses: actions/checkout@").slice(1);
    expect(checkouts.length).toBe(2);
    for (const checkout of checkouts)
      expect(checkout.split(/\n\s+- /)[0]).toMatch(/persist-credentials: false/);
  });

  it("runs the app in a job with a read-only token and no GitHub token in its steps", () => {
    const job = all.get("bluesky") ?? "";
    expect(job.match(/^ {4}permissions:\n((?: {6}.*\n)+)/m)?.[1].trim()).toBe("contents: read");
    expect(job).not.toMatch(/github\.token|GH_TOKEN|GITHUB_TOKEN/);
  });

  it("passes inputs to run steps only through env", () => {
    const runs = [...workflow.matchAll(/^\s+run:\s*(\|\n(?:\s{10,}.*\n?)+|.*)$/gm)].map(
      (m) => m[1],
    );
    expect(runs.length).toBeGreaterThan(10);
    for (const run of runs) expect(run).not.toMatch(/\$\{\{/);
  });

  it("uses only Actions the repository already pins, by full SHA", () => {
    const others = fs
      .readdirSync(path.join(repoRoot, ".github/workflows"))
      .filter((f) => f !== "corpus.yml")
      .map((f) => read(`.github/workflows/${f}`))
      .join("\n");
    const used = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(5);
    for (const action of used) {
      expect(action).toMatch(/^[\w-]+\/[\w/-]+@[0-9a-f]{40}$/);
      expect(others, action).toContain(action);
    }
  });

  it("summarises in a separate job that runs no app code", () => {
    const job = all.get("summary") ?? "";
    expect(job).toMatch(/^ {4}needs:\s*bluesky\s*$/m);
    expect(job).toMatch(/^ {4}if:\s*\$\{\{ !cancelled\(\) \}\}$/m);
    expect(job.match(/^ {4}permissions:\n((?: {6}.*\n)+)/m)?.[1].trim()).toBe(
      "contents: read\n      actions: read",
    );
    expect(job).not.toMatch(/docker|host\.sh|container\.sh|bun install|npm (?:install|ci)/);
    // The only script it runs is corpus.mjs summary.
    expect([...job.matchAll(/node (\S+) (\w[\w-]*)/g)].map((m) => [m[1], m[2]])).toEqual([
      ["packages/vitest-native/validation/corpus/corpus.mjs", "summary"],
    ]);
  });

  it("gives the app job longer than all its step timeouts together", () => {
    const job = all.get("bluesky") ?? "";
    const stepMinutes = steps(job).map((step) =>
      Number(step.match(/^ {8}timeout-minutes:\s*(\d+)$/m)?.[1] ?? 0),
    );
    expect(stepMinutes.filter(Boolean).length).toBeGreaterThanOrEqual(10);
    const total = stepMinutes.reduce((a, b) => a + b, 0);
    expect(Number(job.match(/^ {4}timeout-minutes:\s*(\d+)$/m)?.[1])).toBeGreaterThan(total);
  });

  it("starts every app container through host.sh", () => {
    const job = all.get("bluesky") ?? "";
    expect(job).not.toMatch(/docker (?:run|create|exec)/);
    const hostSteps = steps(job).filter((step) => /host\.sh"? (\w[\w-]*)/.test(step));
    expect(hostSteps.length).toBeGreaterThanOrEqual(10);
  });
});

describe("host.sh", () => {
  it("runs every container with the hardened flags", () => {
    const flags = hostScript
      .match(/^FLAGS=\(([^)]*)\)/m)?.[1]
      .split(/\s+/)
      .filter(Boolean);
    expect(flags).toEqual([
      "--init",
      "--user",
      "node",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "4096",
      "--memory",
      "12g",
      "--memory-swap",
      "12g",
    ]);
    const runs = hostScript.match(/docker run\b.*/g) ?? [];
    expect(runs.length).toBe(3);
    for (const run of runs) expect(run).toContain('--rm "${FLAGS[@]}"');
  });

  it("mounts no host path read-write", () => {
    const mounts = [...hostScript.matchAll(/-v "?([^"\s]+:[^"\s]+)"?/g)].map((m) => m[1]);
    expect(mounts.length).toBeGreaterThan(8);
    for (const mount of mounts) {
      const source = mount.split(":")[0];
      if (source.startsWith("vn-corpus-") || source.startsWith("$volume")) continue;
      expect(mount, mount).toMatch(/:ro$/);
    }
  });

  it("turns the network off for every step after install", () => {
    const calls = [...hostScript.matchAll(/run_in (net|nonet)\b.*-- (\w[\w-]*)/g)].map(
      (m) => `${m[2]} ${m[1]}`,
    );
    expect(new Set(calls)).toEqual(
      new Set([
        "probe net",
        "clone net",
        "record net",
        "install net",
        "full-install net",
        "wire nonet",
        "du nonet",
        "swap nonet",
        "compare nonet",
        "plant nonet",
      ]),
    );
  });

  it("fences a container's stdout and stderr, and stops it before its step's timeout", () => {
    expect(hostScript).toMatch(
      /^ {2}timeout -k 30 "\$left" "\$\{args\[@\]\}" .* "\$@" 2>&1 \|\| rc=\$\?$/m,
    );
    // The closing marker starts its own line, and a deadline stop is named as one.
    expect(hostScript).toMatch(/^ {2}printf '\\n::%s::\\n' "\$token"$/m);
    expect(hostScript).toMatch(/^ {2}if \[ "\$rc" = 124 \]; then infra ".* timed out /m);
    expect(hostScript).toMatch(/^DEADLINE=.*\$\{STEP_MINUTES:-0\} \* 60 - 120 \)\)$/m);
    expect(hostScript).toMatch(/run_in net -- probe 2>&1 \| tee/);
    // Every step whose command starts a container says its own timeout to host.sh.
    const containerSteps = steps(new Map(jobs(workflow)).get("bluesky") ?? "").filter((step) =>
      /host\.sh" (?:probe|install|wire|compare|full-install|plant)\b/.test(step),
    );
    expect(containerSteps.length).toBe(7);
    for (const step of containerSteps) {
      const minutes = step.match(/^ {8}timeout-minutes: (\d+)$/m)?.[1];
      expect(minutes, step).toBeDefined();
      expect(step.match(/^ {10}STEP_MINUTES: (\d+)$/m)?.[1], step).toBe(minutes);
    }
  });

  it.skipIf(process.platform === "win32")("and container.sh parse as bash", () => {
    for (const script of ["host.sh", "container.sh"])
      execFileSync("bash", ["-n", path.join(corpus, script)]);
  });
});

describe("container.sh compare", () => {
  const compare = containerScript.match(/^ {2}compare\)\n([\s\S]*?)^ {4};;$/m)?.[1] ?? "";

  it("touches a .snap while compare runs, after the count before it, for the snap fault", () => {
    const at = (text: string) => {
      const i = compare.indexOf(text);
      expect(i, text).toBeGreaterThan(-1);
      return i;
    };
    const before = at('snaps > "/out/$name.snaps-before"');
    const write = at('(sleep 5; echo "// injected" >> "$file") &');
    const run = at("node node_modules/vitest-native/dist/cli.mjs compare");
    const wait = at('wait "$fault"');
    const after = at('snaps > "/out/$name.snaps-after"');
    expect(before < write && write < run && run < wait && wait < after).toBe(true);
  });

  it.skipIf(process.platform === "win32")("counts a changed .snap whose path git quotes", () => {
    const snaps = compare.match(/^\s*(snaps\(\) \{.*\})$/m)?.[1];
    expect(snaps).toBeDefined();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corpus-snaps-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
      git("init", "-q");
      const names = ["plain.snap", "with space.snap", 'quo"te.snap', "tab\there.snap"];
      for (const name of names) fs.writeFileSync(path.join(dir, name), "a\n");
      git("add", ".");
      git("commit", "-qm", "init");
      const count = () =>
        execFileSync("bash", ["-c", `${snaps}\nsnaps`], { cwd: dir, encoding: "utf8" }).trim();
      expect(count()).toBe("0");
      for (const name of names) fs.appendFileSync(path.join(dir, name), "b\n");
      expect(count()).toBe(String(names.length));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("build inputs", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const fakeGit = (known: Record<string, string>, ancestorOfMain: boolean, tagged = "") => ({
    out: (args: string[]) =>
      args[0] === "rev-parse"
        ? (known[args.at(-1)!] ?? null)
        : args[0] === "tag"
          ? tagged || null
          : null,
    ok: (args: string[]) => args[0] === "merge-base" && ancestorOfMain,
  });

  it("accepts only a full SHA or a release tag", () => {
    expect(parseRef(sha)).toEqual({ kind: "sha", value: sha });
    expect(parseRef("v0.16.1")).toEqual({ kind: "tag", value: "v0.16.1" });
    expect(parseRef("v0.16.0-rc.1")).toEqual({ kind: "tag", value: "v0.16.0-rc.1" });
    for (const bad of [
      "",
      "main",
      sha.slice(0, 12),
      `${sha}\n`,
      sha.toUpperCase(),
      "--upload-pack=x",
      "v1.2.3;rm",
      "refs/pull/1/head",
      "v1.2.3-$(id)",
    ])
      expect(() => parseRef(bad), JSON.stringify(bad)).toThrow(/not a full 40-character/);
  });

  it("requires a SHA to be an ancestor of origin/main or of a tag", () => {
    const known = { [`${sha}^{commit}`]: sha };
    expect(resolveRef(sha, fakeGit(known, true))).toBe(sha);
    expect(resolveRef(sha, fakeGit(known, false, "v0.16.1"))).toBe(sha);
    expect(() => resolveRef(sha, fakeGit(known, false))).toThrow(/neither an ancestor/);
    expect(() => resolveRef(sha, fakeGit({}, true))).toThrow(/not in this repository/);
  });

  it("resolves a tag to its commit", () => {
    const known = { "refs/tags/v0.16.1^{commit}": sha };
    expect(resolveRef("v0.16.1", fakeGit(known, false))).toBe(sha);
    expect(() => resolveRef("v9.9.9", fakeGit(known, false))).toThrow(/not in this repository/);
  });
});

// ---- tar fixtures --------------------------------------------------------------------

interface Member {
  name: string;
  type?: string;
  data?: string | Buffer;
  linkname?: string;
  size?: number;
}

function header({ name, type = "0", linkname = "" }: Member, size: number) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100);
  h.write("0001750\0", 108);
  h.write("0001750\0", 116);
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(type, 156);
  h.write(linkname, 157, 100, "utf8");
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return h;
}

function tar(members: Member[]) {
  const parts: Buffer[] = [];
  for (const member of members) {
    const data = Buffer.from(member.data ?? "");
    parts.push(header(member, member.size ?? data.length), data);
    parts.push(Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

/** A PAX header member that renames the next member. */
function paxPath(value: string): Member {
  const body = ` path=${value}\n`;
  let length = body.length;
  while (`${length}${body}`.length !== length) length = `${length}${body}`.length;
  return { name: "PaxHeaders/x", type: "x", data: `${length}${body}` };
}

const limits = { files: 10, bytes: 1000 };

describe("copy-out", () => {
  it("accepts regular files with plain relative names under the root", () => {
    const result = readTar(
      tar([
        { name: "out/", type: "5" },
        { name: "out/candidate.json", data: '{"a":1}' },
        { name: "out/install/", type: "5" },
        { name: "out/install/pnpm-lock.yaml", data: "lockfileVersion: '9.0'\n" },
      ]),
      limits,
    );
    expect(result.stop).toBeNull();
    expect(result.rejected).toEqual([]);
    expect(result.accepted.map((f: { name: string }) => f.name)).toEqual([
      "candidate.json",
      "install/pnpm-lock.yaml",
    ]);
    expect(result.accepted[0].data.toString()).toBe('{"a":1}');
  });

  it("rejects links and devices without reading them as files", () => {
    const result = readTar(
      tar([
        { name: "out/planted-link", type: "2", linkname: "/etc/passwd" },
        { name: "out/hard", type: "1", linkname: "out/candidate.json" },
        { name: "out/dev", type: "3" },
        { name: "out/fifo", type: "6" },
        { name: "out/ok.txt", data: "ok" },
      ]),
      limits,
    );
    expect(result.rejected.map((r: { reason: string }) => r.reason)).toEqual([
      "symlink",
      "hard link",
      "character device",
      "fifo",
    ]);
    expect(result.accepted.map((f: { name: string }) => f.name)).toEqual(["ok.txt"]);
  });

  it("rejects names that are not plain relative names, including through a PAX header", () => {
    const result = readTar(
      tar([
        { name: "out/../escape", data: "x" },
        { name: "/etc/out", data: "x" },
        { name: "out/.hidden", data: "x" },
        { name: "elsewhere/file", data: "x" },
        { name: "out/a//b", data: "x" },
        paxPath("out/../../home/runner/x"),
        { name: "out/innocent", data: "x" },
        { name: "out/dup", data: "1" },
        { name: "out/dup", data: "2" },
      ]),
      limits,
    );
    expect(result.rejected.map((r: { name: string }) => r.name)).toEqual([
      "out/../escape",
      "/etc/out",
      "out/.hidden",
      "elsewhere/file",
      "out/a//b",
      "out/../../home/runner/x",
      "out/dup",
    ]);
    expect(result.accepted.map((f: { name: string }) => f.name)).toEqual(["dup"]);
    expect(relativeName("out", "out")).toBe("");
    expect(relativeName("out/x/y.json", "out")).toBe("x/y.json");
    expect(relativeName("out/x/../y", "out")).toBeNull();
  });

  it("stops at an oversize output, a file count or a malformed header", () => {
    const big = readTar(
      tar([
        { name: "out/a", data: "x".repeat(600) },
        { name: "out/b", data: "y".repeat(401) },
      ]),
      limits,
    );
    expect(big.stop).toMatch(/more than 1000 bytes/);
    expect(big.accepted.map((f: { name: string }) => f.name)).toEqual(["a"]);
    // A declared size past the cap stops before its data is read.
    const declared = readTar(tar([{ name: "out/huge", size: 2 ** 30 }]), limits);
    expect(declared.stop).toMatch(/more than 1000 bytes/);
    const many = readTar(
      tar(Array.from({ length: 11 }, (_, i) => ({ name: `out/f${i}`, data: "x" }))),
      limits,
    );
    expect(many.stop).toBe("more than 10 files");
    expect(many.accepted.length).toBe(10);
    const broken = tar([{ name: "out/a", data: "x" }]);
    broken[0] ^= 1;
    expect(readTar(broken, limits).stop).toBe("a malformed tar header");
  });

  describe("command", () => {
    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    const run = (input: Buffer, appLimits = limits) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corpus-copy-out-"));
      dirs.push(dir);
      fs.writeFileSync(path.join(dir, "app.json"), JSON.stringify({ limits: appLimits }));
      const dest = path.join(dir, "dest");
      const result = spawnSync(
        process.execPath,
        [
          path.join(corpus, "corpus.mjs"),
          "copy-out",
          dest,
          path.join(dir, "app.json"),
          path.join(dir, "report.json"),
        ],
        { input, encoding: "utf8" },
      );
      const report = JSON.parse(fs.readFileSync(path.join(dir, "report.json"), "utf8"));
      return { status: result.status, dest, report, output: result.stdout + result.stderr };
    };

    it("writes the accepted files only, and fails on a planted symlink", () => {
      const { status, dest, report } = run(
        tar([
          { name: "out/candidate.exit", data: "0\n" },
          { name: "out/planted-link", type: "2", linkname: "/etc/passwd" },
        ]),
      );
      expect(status).toBe(1);
      expect(fs.readdirSync(dest)).toEqual(["candidate.exit"]);
      expect(fs.readFileSync(path.join(dest, "candidate.exit"), "utf8")).toBe("0\n");
      expect(report.rejected).toEqual([{ name: "out/planted-link", reason: "symlink" }]);
    });

    it("fails on an oversize output, reading no further than its cap", () => {
      const { status, report } = run(tar([{ name: "out/oversize.bin", data: Buffer.alloc(5000) }]));
      expect(status).toBe(1);
      expect(report.stop).toMatch(/more than 1000 bytes/);
      expect(report.accepted).toEqual([]);
    });

    it("prints no member name that could start a workflow command on the runner", () => {
      // The runner reads a workflow command at the start of any line it splits off.
      const lineSeparator = String.fromCharCode(0x2028);
      const forged = `\n::error title=vitest-native::forged\r::add-mask::FAIL${lineSeparator}::warning::x`;
      const { status, report, output } = run(
        tar([
          { name: `out/link${forged}`, type: "2", linkname: "/etc/passwd" },
          { name: `out/x${forged}`, data: Buffer.alloc(5000) },
        ]),
      );
      expect(status).toBe(1);
      expect(report.rejected.map((r: { name: string }) => r.name)).toEqual([`out/link${forged}`]);
      expect(report.stopAt).toBe(`out/x${forged}`);
      expect(output).toContain(
        String.raw`1 rejected; stopped at more than 1000 bytes of files (a member of 5000 bytes) at "out/x\n::error`,
      );
      const lines = output.split(new RegExp(`\r\n|[\n\r${lineSeparator}]`));
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) expect(line).not.toMatch(/^\s*::/);
      expect(output).not.toMatch(/[^\n\x20-\x7e]/);
    });

    it("passes a clean output", () => {
      const { status, report } = run(tar([{ name: "out/candidate.json", data: "{}" }]));
      expect(status).toBe(0);
      expect(report).toEqual({
        accepted: [{ name: "candidate.json", bytes: 2 }],
        rejected: [],
        stop: null,
        stopAt: null,
      });
    });
  });
});

// ---- verdicts ------------------------------------------------------------------------

const passed = { status: "passed" };
const failed = { status: "failed" };
const test = (title: string, bucket: string, jest = passed, vitest = passed) => ({
  bucket,
  file: "src/a.test.ts",
  ancestors: ["block"],
  title,
  jest,
  vitest,
});
const id = (title: string) => `src/a.test.ts › block › ${title}`;
const report = (tests = [test("known", "regression", passed, failed)], jestPassed = 10) => ({
  verdict: { jestPassed, confirmed: jestPassed - 1 },
  counts: { "same-pass": 9, regression: 1 },
  tests,
});
const base = {
  name: "candidate",
  exitCode: 1,
  snapsBefore: 0,
  snapsAfter: 0,
  report: report(),
  baseline: [id("known")],
  workload: { jestPassed: 10 },
};

describe("verdict", () => {
  it("passes when every unconfirmed test is in the baseline and the workload matches", () => {
    const verdict = judgeBuild(base);
    expect(verdict.class).toBe("verdict-pass");
    expect(verdict.problems).toEqual([]);
    expect(verdict.nonSame).toEqual([{ bucket: "regression", test: id("known") }]);
  });

  it("fails on each of the four compare conditions", () => {
    const fail = (change: Partial<typeof base>) => judgeBuild({ ...base, ...change });
    expect(fail({ exitCode: 2 }).problems).toEqual([expect.stringMatching(/^compare exited 2/)]);
    expect(fail({ exitCode: 2, report: null }).class).toBe("verdict-fail");
    expect(fail({ snapsAfter: 1 }).problems).toEqual([
      expect.stringMatching(/\.snap file was touched/),
    ]);
    expect(fail({ snapsBefore: 1 }).class).toBe("verdict-fail");
    expect(fail({ workload: { jestPassed: 11 } }).problems).toEqual([
      "Jest passed 10 tests, the recorded workload is 11",
    ]);
    const unbaselined = fail({
      report: report([
        test("known", "regression", passed, failed),
        test("new", "only-jest", passed, null as never),
      ]),
    });
    expect(unbaselined.class).toBe("verdict-fail");
    expect(unbaselined.newlyUnconfirmed).toEqual([id("new")]);
    // A title-shape match is never a confirmation.
    const shape = { ...test("shaped", "same-pass"), matchedBy: "shape" };
    expect(
      fail({ report: report([test("known", "regression", passed, failed), shape]) })
        .newlyUnconfirmed,
    ).toEqual([id("shaped")]);
  });

  it("is infra when compare gave nothing to judge", () => {
    expect(judgeBuild({ ...base, exitCode: 124 }).class).toBe("infra");
    expect(judgeBuild({ ...base, exitCode: null }).class).toBe("infra");
    expect(judgeBuild({ ...base, report: null }).class).toBe("infra");
  });

  it("is infra, without repeating the value, when a report count is not a whole number", () => {
    const hostile = "@danfry1 #1";
    const good = report();
    const bad = {
      jestPassed: { ...good, verdict: { ...good.verdict, jestPassed: hostile } },
      confirmed: { ...good, verdict: { ...good.verdict, confirmed: hostile } },
      "a count": { ...good, counts: { ...good.counts, regression: hostile } },
      "a negative count": { ...good, counts: { regression: -1 } },
      "a fraction": { ...good, verdict: { ...good.verdict, confirmed: 1.5 } },
      "no verdict": { ...good, verdict: undefined },
    };
    for (const [label, hostileReport] of Object.entries(bad)) {
      const build = judgeBuild({ ...base, report: hostileReport });
      expect(build, label).toEqual({
        name: "candidate",
        class: "infra",
        problems: ["the JSON report holds a count that is not a whole number"],
      });
      const markdown = renderSummary(
        { app: "bluesky", mode: "compare", fault: "none", class: "infra", builds: [build] },
        0,
      );
      expect(markdown, label).not.toMatch(/danfry1|&#64;|&#35;|-1|1&#46;5/);
    }
  });

  it("classes the run: infra first, then any failure", () => {
    const pass = { class: "verdict-pass" };
    const fail = { class: "verdict-fail" };
    expect(runClass([], [pass])).toBe("verdict-pass");
    expect(runClass([], [pass, fail])).toBe("verdict-fail");
    expect(runClass([], [pass], ["a bucket differs"])).toBe("verdict-fail");
    expect(runClass(["copy-out rejected x"], [fail])).toBe("infra");
    expect(runClass([], [fail, { class: "infra" }])).toBe("infra");
  });

  it("injects the data faults so the judge must fail", () => {
    const data = {
      workload: { jestPassed: 10 },
      baseline: [id("known"), id("gone")],
      unconfirmed: [id("known")],
    };
    const workload = applyFault("workload", data);
    expect(judgeBuild({ ...base, ...workload }).class).toBe("verdict-fail");
    const unbaselined = applyFault("unbaselined", data);
    expect(unbaselined.baseline).toEqual([id("gone")]);
    expect(judgeBuild({ ...base, ...unbaselined }).class).toBe("verdict-fail");
    expect(applyFault("none", data)).toEqual({ workload: data.workload, baseline: data.baseline });
    expect(() => applyFault("unbaselined", { ...data, unconfirmed: [] })).toThrow(
      /no baseline test/,
    );
  });

  it("compares the per-test buckets of two runs", () => {
    expect(bucketDifferences(report(), report())).toEqual([]);
    const other = {
      ...report([test("known", "same-fail", failed, failed)]),
      counts: { "same-pass": 9, "same-fail": 1 },
    };
    expect(bucketDifferences(report(), other)).toEqual([
      `${id("known")}: regression → same-fail`,
      "count of regression: 1 → 0",
      "count of same-fail: 0 → 1",
    ]);
  });

  it("refuses a candidate whose dependencies differ from the reference's", () => {
    const reference = {
      dependencies: { "magic-string": "^1.4.5" },
      peerDependencies: { vite: "^8.0.5" },
    };
    expect(differentDependencies(reference, structuredClone(reference))).toEqual([]);
    expect(
      differentDependencies(reference, {
        dependencies: { "magic-string": "^1.5.0" },
        peerDependencies: { vite: "^8.0.5", react: ">=19" },
      }),
    ).toEqual([
      'dependencies.magic-string: "^1.4.5" → "^1.5.0"',
      'peerDependencies.react: - → ">=19"',
    ]);
    expect(
      differentDependencies(
        { ...reference, peerDependenciesMeta: { vite: { optional: true } } },
        { ...reference, optionalDependencies: { fsevents: "^2.3.3" } },
      ),
    ).toEqual([
      'optionalDependencies.fsevents: - → "^2.3.3"',
      'peerDependenciesMeta.vite: {"optional":true} → -',
    ]);
  });

  it("exits 3 only on a dependency difference, so a crash is not reported as one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corpus-deps-"));
    try {
      const write = (name: string, manifest: object) => {
        fs.writeFileSync(path.join(dir, name), JSON.stringify(manifest));
        return path.join(dir, name);
      };
      const a = write("a.json", { dependencies: { x: "1" } });
      const b = write("b.json", { dependencies: { x: "2" } });
      const run = (...files: string[]) =>
        spawnSync(process.execPath, [path.join(corpus, "corpus.mjs"), "same-deps", ...files], {
          encoding: "utf8",
        }).status;
      expect(run(a, a)).toBe(0);
      expect(run(a, b)).toBe(3);
      expect(run(a, path.join(dir, "missing.json"))).toBe(1);
      fs.writeFileSync(path.join(dir, "bad.json"), "{");
      expect(run(a, path.join(dir, "bad.json"))).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // host.sh names every field the check compares.
    const message = hostScript.match(/infra "\$name (differs from the reference in [^"]*)"/)?.[1];
    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "peerDependenciesMeta",
    ])
      expect(message).toMatch(new RegExp(`\\b${field}\\b`));
    // container.sh passes exit 3 on and names any other failure itself.
    const swap = containerScript.match(/^ {2}swap\)\n([\s\S]*?)^ {4};;$/m)?.[1] ?? "";
    expect(swap).toMatch(/\[ "\$rc" != 3 \] \|\| exit 3\n\s+\[ "\$rc" = 0 \] \|\| die /);
  });
});

describe("summary", () => {
  it("escapes every character that could make markup, a link, a mention or a reference", () => {
    const hostile = "@maintainer #1 [x](https://e.vil) <img src=x> `code` _em_ *b* | ~s~ \\ !";
    const escaped = escapeText(hostile);
    expect(escaped.replace(/&#\d+;/g, "")).not.toMatch(/[@#[\]()<>`_*|~\\!&]/);
    expect(escaped).toContain("&#64;maintainer &#35;1 &#91;x&#93;");
    expect(escapeText("a\nb")).toBe("a&#10;b");
    expect(escapeText("a\nb", { newlines: true })).toBe("a\nb");
    expect(escapeText("x".repeat(400))).toBe(`${"x".repeat(300)}&#8230;`);
    // A character outside the BMP is one entity, not two broken halves.
    expect(escapeText("a😀b")).toBe("a&#128512;b");
  });

  it("caps the bucket table and says how many buckets it left out", () => {
    const counts = Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`b${i}`, i]));
    const markdown = renderSummary(
      {
        app: "bluesky",
        mode: "compare",
        fault: "none",
        class: "verdict-fail",
        builds: [{ name: "candidate", class: "verdict-fail", jestPassed: 1, confirmed: 1, counts }],
      },
      0,
    );
    expect(markdown.match(/^\| <code>b\d+<\/code> \|/gm)?.length).toBe(200);
    expect(markdown).not.toContain("<code>b200</code>");
    expect(markdown).toContain("| | 5 more |");
  });

  it("leaves no bare URL or www. name to become a link", () => {
    const escaped = escapeText("see https://evil.example/x or www.evil.example, HTTP://E.VIL");
    expect(escaped).not.toMatch(/[.:/]/);
    expect(escaped).toBe(
      "see https&#58;&#47;&#47;evil&#46;example&#47;x or www&#46;evil&#46;example, HTTP&#58;&#47;&#47;E&#46;VIL",
    );
  });

  it("renders app-chosen names only escaped, inside code", () => {
    const name =
      "@everyone <script>alert(1)</script> #42 [link](http://x) https://evil.example/a www.evil.example";
    const markdown = renderSummary(
      {
        app: "bluesky",
        mode: "compare",
        fault: "none",
        class: "verdict-fail",
        infra: [
          {
            text: "copy-out rejected (symlink)",
            name: "out/https://evil.example/www.evil.example",
          },
        ],
        builds: [
          {
            name: "candidate",
            class: "verdict-fail",
            problems: [`unconfirmed: ${name}`],
            jestPassed: 10,
            confirmed: 9,
            counts: { regression: 1 },
            fixed: [],
            newlyUnconfirmed: [name],
            nonSame: [{ bucket: "regression", test: name }],
          },
        ],
        differences: [],
      },
      0,
    );
    expect(markdown).toContain("## Corpus <code>bluesky</code>: FAIL");
    expect(markdown).toContain("cache save was refused");
    for (const raw of ["@everyone", "<script", "#42", "[link]", "(http", "://", "www."])
      expect(markdown).not.toContain(raw);
    expect(markdown).not.toMatch(/https?:|www\./i);
    expect(markdown).toContain(
      "- infra: copy-out rejected &#40;symlink&#41; <code>out&#47;https&#58;",
    );
    expect(markdown).toContain("<code>&#64;everyone &#60;script&#62;");
  });

  it("shows the copy-out's rejected and stop names only inside code", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corpus-judge-"));
    try {
      fs.writeFileSync(path.join(dir, "app.json"), JSON.stringify({ name: "bluesky" }));
      const names = ["out/@everyone #42", "out/x\n::error::y www.evil.example"];
      fs.writeFileSync(
        path.join(dir, "copy-out.json"),
        JSON.stringify({
          accepted: [],
          rejected: [{ name: names[0], reason: "symlink" }],
          stop: "a truncated stream",
          stopAt: names[1],
        }),
      );
      const judgeArgs = ["judge", dir, dir, "", "record", "none"];
      execFileSync(process.execPath, [path.join(corpus, "corpus.mjs"), ...judgeArgs]);
      const verdict = JSON.parse(fs.readFileSync(path.join(dir, "verdict.json"), "utf8"));
      expect(verdict.class).toBe("infra");
      const infraLines = renderSummary(verdict, 0)
        .split("\n")
        .filter((line) => line.startsWith("- infra: copy-out"));
      expect(infraLines).toEqual([
        "- infra: copy-out rejected &#40;symlink&#41; <code>out&#47;&#64;everyone &#35;42</code>",
        "- infra: copy-out stopped at a truncated stream " +
          "<code>out&#47;x&#10;&#58;&#58;error&#58;&#58;y www&#46;evil&#46;example</code>",
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never shows a class it does not know as a result", () => {
    const markdown = renderSummary(
      { app: "x", mode: "compare", fault: "none", class: "verdict-pass<b>" },
      1,
    );
    expect(markdown).toContain("INFRA");
    expect(markdown).toContain("FAIL: the app job's cache save left 1");
  });
});

describe("lockfile ages", () => {
  const lock = [
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "  .:",
    "    dependencies:",
    "      react:",
    "        specifier: 19.2.3",
    "        version: 19.2.3",
    "",
    "packages:",
    "",
    "  '@babel/core@7.29.0':",
    "    resolution: {integrity: sha512-x}",
    "",
    "  react@19.2.3:",
    "    resolution: {integrity: sha512-y}",
    "",
    "  '@scope/tool@1.0.0-beta.2':",
    "    resolution: {integrity: sha512-z}",
    "",
    "  vitest-native@file:../../vn/vitest-native.tgz:",
    "    resolution: {integrity: sha512-w, tarball: file:../../vn/vitest-native.tgz}",
    "",
    "snapshots:",
    "",
    "  react@19.2.3: {}",
    "",
  ].join("\n");

  it("reads the registry packages a pnpm lockfile resolves, and the others apart", () => {
    expect(lockedPackages(lock)).toEqual({
      registry: ["@babel/core@7.29.0", "@scope/tool@1.0.0-beta.2", "react@19.2.3"],
      other: ["vitest-native@file:../../vn/vitest-native.tgz"],
    });
  });

  it("expands the app's exemptions against the lockfile", () => {
    const yaml =
      "packages:\n  - .\nminimumReleaseAgeExclude:\n  - '@scope/*'\n  - react@19.2.3\n  - \"left-pad\"\nother: 1\n";
    const patterns = yamlList(yaml, "minimumReleaseAgeExclude");
    expect(patterns).toEqual(["@scope/*", "react@19.2.3", "left-pad"]);
    const { registry } = lockedPackages(lock);
    expect(registry.filter((p: string) => patterns.some((q: string) => matches(p, q)))).toEqual([
      "@scope/tool@1.0.0-beta.2",
      "react@19.2.3",
    ]);
    expect(matches("@scope/tool@1.0.0", "@scope/tool")).toBe(true);
    expect(matches("@scopex/tool@1.0.0", "@scope/*")).toBe(false);
  });

  it("holds back a package under the floor or with no publish time", () => {
    const now = Date.parse("2026-12-08T00:00:00Z");
    const published = new Map([
      ["old@1.0.0", "2026-11-01T00:00:00Z"],
      ["edge@1.0.0", "2026-12-01T00:00:00Z"],
      ["new@1.0.0", "2026-12-01T00:00:01Z"],
    ]);
    expect(
      underFloor(["old@1.0.0", "edge@1.0.0", "new@1.0.0", "missing@1.0.0"], published, now, 7),
    ).toEqual(["new@1.0.0", "missing@1.0.0"]);
  });
});
