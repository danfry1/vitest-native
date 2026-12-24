// Run a command with a hard deadline, and say what its tests were doing if it passes it.
//
// The second layer of the hang guard (the first is scripts/ci/hang-reporter.mjs, inside
// Vitest). This one covers what a reporter cannot see: a main process that is itself
// stuck, a global setup that never returns, or a script that runs Vitest on its own. At
// the deadline the whole process tree gets SIGTERM, then SIGKILL 5 s later, and the
// progress log the reporter wrote says which files and tests were still running.
//
// Two more limits stop it the same way. A per-file limit (`fileLimitMs`) stops it when one
// test file has been running that long, read from the progress log's timestamps, so a
// stuck file fails in minutes even while other files keep the run busy. An abort signal
// (`signal`) stops it from outside: the CI wrappers use one to stop at the job's deadline
// (`jobDeadlineMs`), so a step finishes, and its log is kept, before the job's own limit.
// A GitHub job still running at its limit loses the running step's whole log (#946; the
// API answers `BlobNotFound`).
//
// A stopped run is given up on 8 s after the stop even if its output pipes are still
// open. `close` waits for every holder of the pipe, and a process outside the group (a
// detached grandchild, or one that escaped the kill) can hold it for ever: then a
// deadline that had fired would still never return.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** What the progress log says was running at the end: file → { test, since }. */
function progressFromLog(logFile) {
  const running = new Map();
  let text;
  try {
    text = fs.readFileSync(logFile, "utf8");
  } catch {
    return running;
  }
  for (const line of text.split("\n")) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // A line cut short by the kill.
    }
    const current = running.get(entry.file);
    if (entry.event === "file-start") {
      if (!current) running.set(entry.file, { test: null, since: entry.at });
    } else if (entry.event === "test-start") {
      running.set(entry.file, { test: entry.test, since: current?.since ?? entry.at });
    } else if (entry.event === "test-end" && current?.test === entry.test) {
      running.set(entry.file, { test: null, since: current.since });
    } else if (entry.event === "file-end") running.delete(entry.file);
    // A later Vitest run in the same script starts with nothing running.
    else if (entry.event === "init" || entry.event === "run-end") running.clear();
  }
  return running;
}

/** What the progress log says was running at the end: file → test (or null). */
export function runningFromLog(logFile) {
  return new Map([...progressFromLog(logFile)].map(([file, { test }]) => [file, test]));
}

/** The files the progress log says have run for `limitMs` or longer at `now`: file → test. */
export function overdueFromLog(logFile, limitMs, now = Date.now()) {
  return new Map(
    [...progressFromLog(logFile)]
      .filter(([, { since }]) => typeof since === "number" && now - since >= limitMs)
      .map(([file, { test }]) => [file, test]),
  );
}

/** Lines describing `running`, for the deadline's error. */
export function describeRunning(running) {
  if (running.size === 0)
    return ["No test file was running (setup, collection, or not a Vitest step)."];
  return [...running].map(([file, test]) =>
    test
      ? `Running: ${file} (test "${test}")`
      : `Running: ${file} (no test reported as running: a test whose start was not reported yet, a hook, or the file's imports)`,
  );
}

/**
 * How long until the job's deadline: VN_JOB_DEADLINE_MS after VN_JOB_STARTED_MS (epoch
 * ms, which the workflow records in the job's first step). 0 when no job deadline is set.
 */
export function jobDeadlineMs(env = process.env, now = Date.now()) {
  const budget = Number(env.VN_JOB_DEADLINE_MS) || 0;
  if (budget <= 0) return 0;
  const started = Number(env.VN_JOB_STARTED_MS);
  if (!(started > 0)) {
    throw new Error(
      "VN_JOB_DEADLINE_MS is set but VN_JOB_STARTED_MS is not: the job's first step must record its start time (.github/workflows/ci.yml).",
    );
  }
  return Math.max(1, started + budget - now);
}

function killTree(child, signal) {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    if (child.exitCode !== null) return;
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  // The whole group, even if the direct child has exited: a descendant that ignored
  // SIGTERM is still in it (ESRCH once the group is gone).
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Not a group leader, or the group is gone: the child itself, if it is still there.
    try {
      child.kill(signal);
    } catch {}
  }
}

/** After a stop: SIGKILL the tree at this point, and stop waiting for its pipes at the next. */
const KILL_AFTER_MS = 5000;
const ABANDON_AFTER_MS = 8000;

/**
 * Run `command args`; under a deadline, with VN_HANG_GUARD=1 and a fresh progress log.
 * Resolves to `{ code, timedOut, stoppedBy, running, overdue, abandoned }`. `stoppedBy`
 * says which limit stopped it: "deadline", "file-limit" or "signal" (null when it ended
 * by itself), and `timedOut` is true for any of them. `running` is what was running then,
 * `overdue` the files past the per-file limit, and `abandoned` true when its pipes were
 * still open after the kill. With none of `deadlineMs`, `fileLimitMs` and `signal`, it is
 * a plain run.
 * Output goes to `stdio` (spawn's option) or, with `onOutput`, to that callback.
 */
export function runWithDeadline(
  command,
  args,
  { deadlineMs, fileLimitMs, signal, env = process.env, onOutput, cwd } = {},
) {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vn-progress-")), "progress.jsonl");
  const guarded = deadlineMs > 0 || fileLimitMs > 0 || signal !== undefined;
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      // Guarded only under a limit: local runs without one are unchanged.
      env: guarded ? { ...env, VN_HANG_GUARD: "1", VN_PROGRESS_LOG: log } : env,
      stdio: onOutput ? ["ignore", "pipe", "pipe"] : "inherit",
      // Its own process group, so a limit can stop the whole tree; only under a limit, so
      // local runs still end with the terminal.
      detached: guarded && process.platform !== "win32",
    });
    if (onOutput) {
      child.stdout.on("data", onOutput);
      child.stderr.on("data", onOutput);
    }
    let stoppedBy = null;
    let running = null;
    let overdue = null;
    let escalate;
    let abandon;
    const stop = (reason) => {
      if (stoppedBy) return;
      stoppedBy = reason;
      // Read before the kill: the log is what the run had reached, not its last gasp.
      running = runningFromLog(log);
      killTree(child, "SIGTERM");
      escalate = setTimeout(() => killTree(child, "SIGKILL"), KILL_AFTER_MS);
      abandon = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(1, true);
      }, ABANDON_AFTER_MS);
    };
    const timer = deadlineMs > 0 ? setTimeout(() => stop("deadline"), deadlineMs) : undefined;
    // A few checks per limit, and at least every 10 s.
    const poll =
      fileLimitMs > 0
        ? setInterval(
            () => {
              const late = overdueFromLog(log, fileLimitMs);
              if (late.size === 0) return;
              overdue = late;
              stop("file-limit");
            },
            Math.min(10_000, Math.max(250, fileLimitMs / 4)),
          )
        : undefined;
    const onAbort = () => stop("signal");
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const forward = (sig) => killTree(child, sig);
    process.on("SIGINT", forward);
    process.on("SIGTERM", forward);
    let settled = false;
    const finish = (code, abandoned = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      clearTimeout(escalate);
      clearTimeout(abandon);
      signal?.removeEventListener("abort", onAbort);
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
      fs.rmSync(path.dirname(log), { recursive: true, force: true });
      const timedOut = stoppedBy !== null;
      resolve({
        code: timedOut ? 1 : (code ?? 1),
        timedOut,
        stoppedBy,
        running,
        overdue,
        abandoned,
      });
    };
    child.on("error", () => finish(1));
    child.on("close", (code) => finish(code));
  });
}

/**
 * The error lines for a run that `runWithDeadline` stopped, naming `what` (a script or a
 * command) and the limit that stopped it. `limits.signal` says what the abort signal
 * stands for.
 */
export function describeStop(what, { stoppedBy, running, overdue, abandoned }, limits) {
  const lines =
    stoppedBy === "file-limit"
      ? [
          `${what} was stopped: a test file ran past the ${limits.fileLimitMs / 1000} s per-file limit.`,
          ...describeRunning(overdue),
        ]
      : [
          stoppedBy === "signal"
            ? `${what} was stopped at ${limits.signal}.`
            : `${what} passed its ${limits.deadlineMs / 1000} s deadline and was stopped.`,
          ...describeRunning(running),
        ];
  if (abandoned) {
    lines.push(
      `Its output was still held open ${ABANDON_AFTER_MS / 1000} s after the stop, by a process outside its process group; no longer waiting for it.`,
    );
  }
  return lines;
}

/** The job deadline's abort signal (none when no job deadline is set), and its label. */
export function jobDeadlineSignal(env = process.env) {
  const remaining = jobDeadlineMs(env);
  if (remaining === 0) return { signal: undefined, label: "", clear: () => {} };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  const minutes = Number(env.VN_JOB_DEADLINE_MS) / 60_000;
  return {
    signal: controller.signal,
    label: `the job's deadline, ${minutes} min after the job started, so that its log is kept`,
    clear: () => clearTimeout(timer),
  };
}
