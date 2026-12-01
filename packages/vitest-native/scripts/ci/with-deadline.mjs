// node scripts/ci/with-deadline.mjs <seconds> -- <command> [args…]
//
// Runs one CI step under the hang guard (scripts/ci/deadline.mjs): the command fails at
// the deadline with the files and tests that were still running, instead of holding the
// job until its own timeout. Exits with the command's code, or 1 at the deadline.
// VN_FILE_LIMIT_MS also stops it once one test file has run that long, naming that file,
// and VN_JOB_DEADLINE_MS (scripts/ci/deadline.mjs) at the job's deadline, if that is sooner.
import { describeStop, jobDeadlineSignal, runWithDeadline } from "./deadline.mjs";

const [seconds, separator, command, ...args] = process.argv.slice(2);
if (!(Number(seconds) > 0) || separator !== "--" || !command) {
  console.error("usage: with-deadline.mjs <seconds> -- <command> [args…]");
  process.exit(2);
}
const deadlineMs = Number(seconds) * 1000;
const fileLimitMs = Number(process.env.VN_FILE_LIMIT_MS) || 0;
let job;
try {
  job = jobDeadlineSignal();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const result = await runWithDeadline(command, args, {
  deadlineMs,
  fileLimitMs,
  signal: job.signal,
});
job.clear();
const { code, timedOut } = result;
if (timedOut) {
  const github = process.env.GITHUB_ACTIONS === "true";
  const lines = describeStop(`\`${[command, ...args].join(" ")}\``, result, {
    deadlineMs,
    fileLimitMs,
    signal: job.label,
  });
  for (const line of lines) console.error(`${github ? "::error::" : "✗ "}${line}`);
}
process.exit(code);
