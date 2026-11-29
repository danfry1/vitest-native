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
// (`signal`) stops it from outside: scripts/run-scripts.mjs uses one to end every script
// at the whole step's deadline, so the step finishes, and its log is kept, before the CI
// job's own limit (#946).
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
  } catch {}
}

/**
 * Run `command args`; under a deadline, with VN_HANG_GUARD=1 and a fresh progress log.
 * Resolves to `{ code, timedOut, stoppedBy, running, overdue }`. `stoppedBy` says which
 * limit stopped it: "deadline", "file-limit" or "signal" (null when it ended by itself),
 * and `timedOut` is true for any of them. `running` is what was running then, and
 * `overdue` the files past the per-file limit.
 * `deadlineMs` 0 or undefined means no deadline, and then no per-file limit either.
 * Output goes to `stdio` (spawn's option) or, with `onOutput`, to that callback.
 */
export function runWithDeadline(
  command,
  args,
  { deadlineMs, fileLimitMs, signal, env = process.env, onOutput, cwd } = {},
) {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vn-progress-")), "progress.jsonl");
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      // Guarded only under a deadline: local runs without one are unchanged.
      env: deadlineMs > 0 ? { ...env, VN_HANG_GUARD: "1", VN_PROGRESS_LOG: log } : env,
      stdio: onOutput ? ["ignore", "pipe", "pipe"] : "inherit",
      // Its own process group, so the deadline can stop the whole tree; only under a
      // deadline, so local runs still end with the terminal.
      detached: deadlineMs > 0 && process.platform !== "win32",
    });
    if (onOutput) {
      child.stdout.on("data", onOutput);
      child.stderr.on("data", onOutput);
    }
    let stoppedBy = null;
    let running = null;
    let overdue = null;
    let escalate;
    const stop = (reason) => {
      if (stoppedBy) return;
      stoppedBy = reason;
      // Read before the kill: the log is what the run had reached, not its last gasp.
      running = runningFromLog(log);
      killTree(child, "SIGTERM");
      escalate = setTimeout(() => killTree(child, "SIGKILL"), 5000);
    };
    const timer = deadlineMs > 0 ? setTimeout(() => stop("deadline"), deadlineMs) : undefined;
    // A few checks per limit, and at least every 10 s.
    const poll =
      deadlineMs > 0 && fileLimitMs > 0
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
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      clearTimeout(escalate);
      signal?.removeEventListener("abort", onAbort);
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
      fs.rmSync(path.dirname(log), { recursive: true, force: true });
      const timedOut = stoppedBy !== null;
      resolve({ code: timedOut ? 1 : (code ?? 1), timedOut, stoppedBy, running, overdue });
    };
    child.on("error", () => finish(1));
    child.on("close", (code) => finish(code));
  });
}

/**
 * The error lines for a run that `runWithDeadline` stopped, naming `what` (a script or a
 * command) and the limit that stopped it.
 */
export function describeStop(what, { stoppedBy, running, overdue }, limits) {
  if (stoppedBy === "file-limit") {
    return [
      `${what} was stopped: a test file ran past the ${limits.fileLimitMs / 1000} s per-file limit.`,
      ...describeRunning(overdue),
    ];
  }
  const header =
    stoppedBy === "signal"
      ? `${what} was stopped at the step's ${limits.stepDeadlineMs / 1000} s deadline.`
      : `${what} passed its ${limits.deadlineMs / 1000} s deadline and was stopped.`;
  return [header, ...describeRunning(running)];
}
