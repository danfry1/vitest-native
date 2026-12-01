/**
 * The hang guard end to end: real Vitest runs that hang, under the CI wrappers
 * (scripts/ci/). Each must fail quickly and name what was running, where before it
 * held the CI job until its own timeout and printed nothing about where.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scratchProject } from "./support/compare-helpers.js";

/** The stuck worker wrote its pid before spinning; after the run it must be gone. */
async function expectWorkerGone(root: string) {
  const pid = Number(fs.readFileSync(path.join(root, "worker.pid"), "utf8"));
  expect(pid).toBeGreaterThan(0);
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 30 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
  const survived = alive();
  if (survived) process.kill(pid, "SIGKILL"); // never leave it spinning, even on failure
  expect(survived).toBe(false);
}

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "ci");

function run(args: string[], env: Record<string, string>, cwd: string) {
  return new Promise<{ code: number | null; output: string; ms: number }>((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, args, {
      cwd,
      // VN_PROGRESS_LOG cleared: under CI this run is itself guarded, and its log is not
      // these scratch runs' to write.
      env: {
        ...process.env,
        VN_PROGRESS_LOG: "",
        // Nor are the CI job's limits theirs.
        VN_FILE_LIMIT_MS: "",
        VN_JOB_DEADLINE_MS: "",
        VN_JOB_STARTED_MS: "",
        ...env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        GITHUB_ACTIONS: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ code, output, ms: Date.now() - started }));
  });
}

const CONFIG = `export default { test: { include: ["*.check.js"], globals: true } };\n`;

describe("hang guard", () => {
  it("fails a test stuck in a synchronous loop, naming the file and the test", async () => {
    const root = scratchProject({
      files: {
        "vitest.config.mjs": CONFIG,
        "ok.check.js": `test("fine", () => {});\n`,
        "spin.check.js": `import fs from "node:fs";\ntest("spins forever", () => { fs.writeFileSync("worker.pid", String(process.pid)); for (;;) {} });\n`,
      },
    });
    const { code, output, ms } = await run(
      [path.join(scripts, "vitest.mjs"), "run"],
      { VN_HANG_GUARD: "1", VN_HANG_IDLE_MS: "4000" },
      root,
    );
    expect(code).toBe(1);
    expect(output).toMatch(/No test progress for 0\.1 min/);
    // The file, always; the test only if the worker reported its start before it stuck.
    expect(output).toMatch(
      /Running: \S*spin\.check\.js \((test "spins forever"|no test reported as running)/,
    );
    expect(output).not.toMatch(/Running: \S*ok\.check\.js/);
    expect(ms).toBeLessThan(60_000);
    await expectWorkerGone(root);
  }, 90_000);

  it("fails a hook stuck in a loop after its tests passed", async () => {
    const root = scratchProject({
      files: {
        "vitest.config.mjs": CONFIG,
        "hook.check.js": `import fs from "node:fs";\ntest("passes", () => {});\nafterAll(() => { fs.writeFileSync("worker.pid", String(process.pid)); for (;;) {} });\n`,
      },
    });
    const { code, output } = await run(
      [path.join(scripts, "vitest.mjs"), "run"],
      { VN_HANG_GUARD: "1", VN_HANG_IDLE_MS: "4000" },
      root,
    );
    expect(code).toBe(1);
    expect(output).toMatch(/Running: \S*hook\.check\.js \(no test reported as running/);
    await expectWorkerGone(root);
  }, 90_000);

  it("stops a run whose main process is stuck, at the step's deadline", async () => {
    // A global setup runs in Vitest's main process: the reporter cannot fire there,
    // so the deadline outside it has to.
    const root = scratchProject({
      files: {
        "vitest.config.mjs": `export default { test: { include: ["*.check.js"], globals: true, globalSetup: ["./gs.mjs"] } };\n`,
        "gs.mjs": `export default () => { for (;;) {} };\n`,
        "a.check.js": `test("never runs", () => {});\n`,
      },
    });
    const { code, output, ms } = await run(
      [
        path.join(scripts, "with-deadline.mjs"),
        "8",
        "--",
        process.execPath,
        path.join(scripts, "vitest.mjs"),
        "run",
      ],
      {},
      root,
    );
    expect(code).toBe(1);
    expect(output).toMatch(/passed its 8 s deadline and was stopped/);
    expect(output).toMatch(/No test file was running/);
    expect(ms).toBeLessThan(40_000);
  }, 90_000);

  it("leaves a run that finishes alone", async () => {
    const root = scratchProject({
      files: { "vitest.config.mjs": CONFIG, "ok.check.js": `test("fine", () => {});\n` },
    });
    const { code, output } = await run(
      [
        path.join(scripts, "with-deadline.mjs"),
        "60",
        "--",
        process.execPath,
        path.join(scripts, "vitest.mjs"),
        "run",
      ],
      {},
      root,
    );
    expect(code).toBe(0);
    expect(output).not.toMatch(/deadline|No test progress/);
  }, 90_000);

  // #946: a step stuck past the CI job's limit lost its whole log. These two limits end
  // a stuck run while the job can still keep its log, and say where it stuck.
  const WAITS = `test("waits", () => new Promise(() => {}), 600_000);\n`;

  it("stops a run at the per-file limit, naming the file and the test", async () => {
    // The idle guard (5 min) and the deadline (60 s) would both fire much later.
    const root = scratchProject({
      files: {
        "vitest.config.mjs": CONFIG,
        "ok.check.js": `test("fine", () => {});\n`,
        "waits.check.js": WAITS,
      },
    });
    const { code, output, ms } = await run(
      [
        path.join(scripts, "with-deadline.mjs"),
        "60",
        "--",
        process.execPath,
        path.join(scripts, "vitest.mjs"),
        "run",
      ],
      { VN_FILE_LIMIT_MS: "3000" },
      root,
    );
    expect(code).toBe(1);
    expect(output).toMatch(/was stopped: a test file ran past the 3 s per-file limit/);
    expect(output).toMatch(/Running: \S*waits\.check\.js \(test "waits"\)/);
    expect(output).not.toMatch(/Running: \S*ok\.check\.js/);
    expect(ms).toBeLessThan(40_000);
  }, 90_000);

  it("ends every script at the job's deadline, reporting the running one and the rest", async () => {
    const vitest = `node ${JSON.stringify(path.join(scripts, "vitest.mjs"))} run`;
    const root = scratchProject({
      files: {
        "package.json": JSON.stringify({
          name: "fx",
          private: true,
          scripts: { hang: vitest, later: vitest },
        }),
        "vitest.config.mjs": CONFIG,
        "waits.check.js": WAITS,
      },
    });
    const { code, output, ms } = await run(
      [path.join(scripts, "..", "run-scripts.mjs"), "--jobs", "1", "hang", "later"],
      {
        VN_SCRIPT_DEADLINE_MS: "60000",
        VN_JOB_STARTED_MS: String(Date.now()),
        VN_JOB_DEADLINE_MS: "15000",
      },
      root,
    );
    expect(code).toBe(1);
    expect(output).toMatch(
      /hang was stopped at the job's deadline, 0\.25 min after the job started/,
    );
    expect(output).toMatch(/Running: \S*waits\.check\.js \(test "waits"\)/);
    expect(output).toMatch(/Not started, at the job's deadline.*: later/);
    expect(ms).toBeLessThan(40_000);
  }, 90_000);

  // A stopped script's `close` waits for every holder of its output pipe. A process
  // outside its process group survives the kill and holds it: before, the deadline fired
  // and the step still never ended. POSIX only: on Windows the kill takes the whole tree.
  describe.skipIf(process.platform === "win32")("output held open after the kill", () => {
    const holder = () =>
      scratchProject({
        files: {
          "package.json": JSON.stringify({
            name: "fx",
            private: true,
            scripts: { hold: "node hold.mjs" },
          }),
          "hold.mjs": [
            `import { spawn } from "node:child_process";`,
            `import fs from "node:fs";`,
            `const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] });`,
            `fs.writeFileSync("holder.pid", String(holder.pid));`,
            `fs.writeFileSync("script.pid", String(process.pid));`,
            `console.log("holding");`,
            `setInterval(() => {}, 1000);`,
          ].join("\n"),
        },
      });
    const killHolder = (root: string) => {
      try {
        process.kill(Number(fs.readFileSync(path.join(root, "holder.pid"), "utf8")), "SIGKILL");
      } catch {}
    };
    const runner = path.join(scripts, "..", "run-scripts.mjs");

    it("still ends the step at a script's deadline", async () => {
      const root = holder();
      try {
        const { code, output, ms } = await run(
          [runner, "hold"],
          { VN_SCRIPT_DEADLINE_MS: "3000" },
          root,
        );
        expect(code).toBe(1);
        expect(output).toMatch(/hold passed its 3 s deadline and was stopped/);
        expect(output).toMatch(/still held open 8 s after the stop/);
        expect(output).toMatch(/holding/);
        expect(ms).toBeLessThan(30_000);
      } finally {
        killHolder(root);
      }
    }, 90_000);

    it("still ends the step at the job's deadline, with no script deadline set", async () => {
      const root = holder();
      try {
        const { code, output, ms } = await run(
          [runner, "hold"],
          { VN_JOB_STARTED_MS: String(Date.now()), VN_JOB_DEADLINE_MS: "3000" },
          root,
        );
        expect(code).toBe(1);
        expect(output).toMatch(/hold was stopped at the job's deadline/);
        expect(output).toMatch(/still held open 8 s after the stop/);
        expect(ms).toBeLessThan(30_000);
        // The stop reached the script itself, with no script deadline to make it a
        // process group of its own.
        const pid = Number(fs.readFileSync(path.join(root, "script.pid"), "utf8"));
        expect(pid).toBeGreaterThan(0);
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch {
          alive = false;
        }
        if (alive) process.kill(pid, "SIGKILL");
        expect(alive).toBe(false);
      } finally {
        killHolder(root);
      }
    }, 90_000);
  });

  it("refuses a job deadline with no recorded job start", async () => {
    const root = scratchProject({ files: { "vitest.config.mjs": CONFIG } });
    const { code, output } = await run(
      [path.join(scripts, "with-deadline.mjs"), "60", "--", process.execPath, "-e", ""],
      { VN_JOB_DEADLINE_MS: "60000" },
      root,
    );
    expect(code).toBe(2);
    expect(output).toMatch(/VN_JOB_DEADLINE_MS is set but VN_JOB_STARTED_MS is not/);
  }, 30_000);
});
