// The corpus workflow's own logic (corpus.yml). Everything here reads the app's output
// as data: nothing it reads is executed, and every name the app chose is escaped before
// it reaches the runner log or the step summary.
//
//   node corpus.mjs inputs                       CANDIDATE and BASELINE, checked and resolved
//   node corpus.mjs copy-out <dest> <app.json> <report.json>   the results volume, from a tar on stdin
//   node corpus.mjs same-deps <installed package.json> <candidate package.json>   exit 3 if they differ
//   node corpus.mjs judge <report dir> <app dir> <builds> <mode> <fault>
//   node corpus.mjs summary <verdict.json> <cache entries>
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// ---- inputs --------------------------------------------------------------------------

/** A build input: a full commit SHA or a release tag. Anything else is refused. */
export function parseRef(value) {
  if (/^[0-9a-f]{40}$/.test(value)) return { kind: "sha", value };
  if (/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.]*)?$/.test(value)) return { kind: "tag", value };
  throw new Error(
    `not a full 40-character commit SHA or a release tag (v1.2.3): ${JSON.stringify(value)}`,
  );
}

/**
 * The commit a build input names. A SHA must be an ancestor of origin/main or of a tag,
 * so a commit fetched from a fork's pull request is refused; a tag must exist.
 * `git.out(args)` returns trimmed stdout or null on failure; `git.ok(args)` the success.
 */
export function resolveRef(value, git) {
  const ref = parseRef(value);
  const spec = ref.kind === "tag" ? `refs/tags/${ref.value}^{commit}` : `${ref.value}^{commit}`;
  const sha = git.out(["rev-parse", "--verify", "--quiet", spec]);
  if (!sha) throw new Error(`${value} is not in this repository's history`);
  if (ref.kind === "tag") return sha;
  if (git.ok(["merge-base", "--is-ancestor", sha, "origin/main"])) return sha;
  if (git.out(["tag", "--contains", sha])) return sha;
  throw new Error(`${value} is neither an ancestor of origin/main nor of a tag`);
}

const shellGit = {
  out(args) {
    try {
      return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch {
      return null;
    }
  },
  ok(args) {
    try {
      execFileSync("git", args, { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  },
};

// ---- copy-out ------------------------------------------------------------------------

/** A tar numeric field: octal only. A base-256 value (a size over 8 GB) is not accepted. */
function octal(field) {
  if (field[0] & 0x80) return null;
  const text = field.toString("latin1").replace(/[\0 ]+$/, "").replace(/^[\0 ]+/, "");
  if (text === "") return 0;
  return /^[0-7]+$/.test(text) ? parseInt(text, 8) : null;
}

const cstring = (field) => {
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? field.length : end).toString("utf8");
};

function checksumOk(header) {
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
  return octal(header.subarray(148, 156)) === sum;
}

/** A PAX extended header's records, as key → value. */
function parsePax(data) {
  const out = {};
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    const length = Number(data.subarray(at, space).toString("latin1"));
    if (space < 0 || !Number.isInteger(length) || length <= 0) break;
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
}

/**
 * A member's name relative to `root`, when it is a plain relative name under it: each
 * part starts with a letter or digit and holds only letters, digits, `.`, `_` and `-`,
 * so `..`, absolute paths, hidden files and empty parts are refused. "" is the root
 * itself; null is a refused name.
 */
export function relativeName(name, root) {
  const trimmed = name.replace(/\/+$/, "");
  if (trimmed === root) return "";
  if (!trimmed.startsWith(`${root}/`)) return null;
  const rest = trimmed.slice(root.length + 1);
  return rest.split("/").every((part) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part)) ? rest : null;
}

const TYPES = { 1: "hard link", 2: "symlink", 3: "character device", 4: "block device", 6: "fifo" };

/**
 * A member's name for the runner log: one line of printable ASCII in double quotes, so
 * no newline in it can start a workflow command (`::error`, `::add-mask::`) on a line.
 */
export const quoteName = (name) =>
  JSON.stringify(name).replace(
    /[^\x20-\x7e]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/**
 * The regular files in a tar of `root` (as `docker cp <ctr>:/<root> -` writes it), read
 * as data and never extracted. Links, devices, other member types and names that are not
 * plain relative names are rejected. Reading stops at a malformed header, at more than
 * `limits.files` files, or at more than `limits.bytes` bytes of file data. `stop` is this
 * reader's own text; the member it stopped at, when there is one, is `stopAt`.
 */
export function readTar(buffer, limits, root = "out") {
  const accepted = [];
  const rejected = [];
  const seen = new Set();
  let stop = null;
  let stopAt = null;
  let total = 0;
  let pax = {};
  let longName = null;
  for (let at = 0; at + 512 <= buffer.length; ) {
    const header = buffer.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    if (!checksumOk(header)) {
      stop = "a malformed tar header";
      break;
    }
    const type = header[156] === 0 ? "0" : String.fromCharCode(header[156]);
    const size = pax.size !== undefined ? Number(pax.size) : octal(header.subarray(124, 136));
    const prefix = cstring(header.subarray(345, 500));
    const name =
      longName ?? pax.path ?? (prefix ? `${prefix}/` : "") + cstring(header.subarray(0, 100));
    if (size === null || !Number.isSafeInteger(size) || size < 0) {
      stop = "a size this reader does not accept";
      stopAt = name;
      break;
    }
    if ((type === "0" || type === "7") && total + size > limits.bytes) {
      stop = `more than ${limits.bytes} bytes of files (a member of ${size} bytes)`;
      stopAt = name;
      break;
    }
    const start = at + 512;
    at = start + Math.ceil(size / 512) * 512;
    if (start + size > buffer.length) {
      stop = "a truncated stream";
      stopAt = name;
      break;
    }
    const data = buffer.subarray(start, start + size);
    if (type === "x") {
      pax = parsePax(data);
      continue;
    }
    if (type === "L") {
      longName = cstring(data);
      continue;
    }
    pax = {};
    longName = null;
    if (type === "g") continue;
    const rel = relativeName(name, root);
    if (type === "5") {
      if (rel === null) rejected.push({ name, reason: "not a plain relative name" });
      continue;
    }
    if (type !== "0" && type !== "7") {
      rejected.push({ name, reason: TYPES[type] ?? `member type ${header[156]}` });
      continue;
    }
    if (rel === null || rel === "") {
      rejected.push({ name, reason: "not a plain relative name" });
      continue;
    }
    if (seen.has(rel)) {
      rejected.push({ name, reason: "a second member with this name" });
      continue;
    }
    if (accepted.length === limits.files) {
      stop = `more than ${limits.files} files`;
      break;
    }
    seen.add(rel);
    total += size;
    accepted.push({ name: rel, data });
  }
  return { accepted, rejected, stop, stopAt };
}

/** Reads stdin up to `cap` bytes; past it, stops reading and reports the overflow. */
async function readCapped(stream, cap) {
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    length += chunk.length;
    if (length > cap) return { buffer: Buffer.concat(chunks), overflow: true };
  }
  return { buffer: Buffer.concat(chunks), overflow: false };
}

async function copyOut(dest, appJson, reportPath) {
  const { limits } = JSON.parse(fs.readFileSync(appJson, "utf8"));
  // Headers, padding and the end marker on top of the files themselves.
  const cap = limits.bytes + (limits.files + 16) * 3 * 512 + 1024 * 1024;
  const { buffer, overflow } = await readCapped(process.stdin, cap);
  const result = readTar(buffer, limits);
  if (overflow && !result.stop) result.stop = `a stream over ${cap} bytes`;
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`${dest} is not empty`);
  for (const { name, data } of result.accepted) {
    const file = path.join(dest, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { flag: "wx" });
  }
  const report = {
    accepted: result.accepted.map(({ name, data }) => ({ name, bytes: data.length })),
    rejected: result.rejected,
    stop: result.stop,
    stopAt: result.stopAt,
  };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 1)}\n`);
  console.log(
    `copy-out: ${report.accepted.length} files accepted, ${report.rejected.length} rejected` +
      (report.stop ? `; stopped at ${report.stop}` : "") +
      (report.stopAt === null ? "" : ` at ${quoteName(report.stopAt)}`),
  );
  return report.rejected.length || report.stop ? 1 : 0;
}

// ---- dependencies --------------------------------------------------------------------

/** The dependency fields that differ between two manifests, as `field.name` keys. */
export function differentDependencies(installed, candidate) {
  const out = [];
  const show = (value) => (value === undefined ? "-" : JSON.stringify(value));
  for (const field of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
    "peerDependenciesMeta",
  ]) {
    const a = installed[field] ?? {};
    const b = candidate[field] ?? {};
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (show(a[name]) !== show(b[name]))
        out.push(`${field}.${name}: ${show(a[name])} → ${show(b[name])}`);
  }
  return out;
}

// ---- judging -------------------------------------------------------------------------

/** A test's identity: file, describe titles and title. */
export const identity = (t) => [t.file, ...(t.ancestors ?? []), t.title].join(" › ");

/** Passed under Jest and confirmed under Vitest, not on a title-shape match alone. */
const confirmed = (t) => t.vitest?.status === "passed" && t.matchedBy !== "shape";

/** The tests Jest passed that Vitest did not confirm. */
export const unconfirmedTests = (report) =>
  (report.tests ?? [])
    .filter((t) => t.jest?.status === "passed" && !confirmed(t))
    .map(identity)
    .sort();

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

/**
 * Whether the report's numbers are all counts. App test code can overwrite the report,
 * and the summary shows these numbers outside <code>, so anything else is refused.
 */
const countsAreNumbers = ({ verdict, counts }) =>
  isCount(verdict?.jestPassed) &&
  isCount(verdict?.confirmed) &&
  (counts == null ||
    (typeof counts === "object" && !Array.isArray(counts) && Object.values(counts).every(isCount)));

/**
 * One build's compare run against the recorded baseline and workload. The class is
 * `infra` when compare did not produce a result to judge, `verdict-fail` on any of the
 * four failure conditions, and `verdict-pass` otherwise.
 */
export function judgeBuild({ name, exitCode, snapsBefore, snapsAfter, report, baseline, workload }) {
  if (exitCode === null || ![0, 1, 2].includes(exitCode))
    return { name, class: "infra", problems: [`compare ended with ${exitCode ?? "no exit code"}`] };
  const problems = [];
  if (exitCode === 2) problems.push("compare exited 2: a runner could not run, or the run changed a project file");
  if (snapsBefore || snapsAfter)
    problems.push(`a Jest .snap file was touched (${snapsBefore} before the run, ${snapsAfter} after)`);
  if (!report) {
    if (exitCode !== 2) return { name, class: "infra", problems: ["compare wrote no JSON report"] };
    return { name, class: "verdict-fail", problems };
  }
  if (!countsAreNumbers(report))
    return {
      name,
      class: "infra",
      problems: [...problems, "the JSON report holds a count that is not a whole number"],
    };
  const unconfirmed = unconfirmedTests(report);
  const known = new Set(baseline);
  const newlyUnconfirmed = unconfirmed.filter((t) => !known.has(t));
  const fixed = baseline.filter((t) => !unconfirmed.includes(t));
  const { jestPassed } = report.verdict;
  if (jestPassed !== workload.jestPassed)
    problems.push(`Jest passed ${jestPassed} tests, the recorded workload is ${workload.jestPassed}`);
  if (newlyUnconfirmed.length)
    problems.push(`${newlyUnconfirmed.length} test(s) Jest passed are unconfirmed and not in the baseline`);
  return {
    name,
    class: problems.length ? "verdict-fail" : "verdict-pass",
    problems,
    jestPassed,
    confirmed: report.verdict.confirmed,
    counts: report.counts ?? {},
    newlyUnconfirmed,
    fixed,
    nonSame: (report.tests ?? [])
      .filter((t) => t.bucket !== "same-pass" && t.bucket !== "same-skip")
      .map((t) => ({ bucket: t.bucket, test: identity(t) })),
  };
}

/**
 * The recorded data with a data-level fault applied, so a run shows the failure that
 * fault must cause. `workload` changes the recorded count; `unbaselined` drops a
 * baseline entry the run still has unconfirmed. Throws when the fault cannot be applied.
 */
export function applyFault(fault, { workload, baseline, unconfirmed }) {
  if (fault === "workload") return { workload: { jestPassed: workload.jestPassed + 1 }, baseline };
  if (fault === "unbaselined") {
    const drop = baseline.find((t) => unconfirmed.includes(t));
    if (!drop) throw new Error("FAULT=unbaselined: no baseline test is unconfirmed in this run");
    return { workload, baseline: baseline.filter((t) => t !== drop) };
  }
  return { workload, baseline };
}

/** The tests whose bucket differs between two compare reports, and differing counts. */
export function bucketDifferences(a, b) {
  const map = (report) => new Map((report.tests ?? []).map((t) => [identity(t), t.bucket]));
  const [ma, mb] = [map(a), map(b)];
  const out = [];
  for (const id of new Set([...ma.keys(), ...mb.keys()]))
    if (ma.get(id) !== mb.get(id))
      out.push(`${id}: ${ma.get(id) ?? "same-pass/same-skip"} → ${mb.get(id) ?? "same-pass/same-skip"}`);
  for (const bucket of new Set([...Object.keys(a.counts ?? {}), ...Object.keys(b.counts ?? {})]))
    if ((a.counts?.[bucket] ?? 0) !== (b.counts?.[bucket] ?? 0))
      out.push(`count of ${bucket}: ${a.counts?.[bucket] ?? 0} → ${b.counts?.[bucket] ?? 0}`);
  return out;
}

/** The run's class: any infra outcome wins, then any failed verdict. */
export function runClass(infra, builds, differences = []) {
  if (infra.length || builds.some((b) => b.class === "infra")) return "infra";
  if (differences.length || builds.some((b) => b.class === "verdict-fail")) return "verdict-fail";
  return "verdict-pass";
}

const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null);
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const readInt = (file) => {
  const text = readText(file);
  return text !== null && /^\d+$/.test(text) ? Number(text) : null;
};

function judge(reportDir, appDir, builds, mode, fault) {
  const app = JSON.parse(fs.readFileSync(path.join(appDir, "app.json"), "utf8"));
  const out = path.join(reportDir, "out");
  const infra = (readText(path.join(reportDir, "infra.txt")) ?? "").split("\n").filter(Boolean);
  const copy = readJson(path.join(reportDir, "copy-out.json"));
  if (!copy) infra.push("the results were not copied out");
  else {
    // Member names are the app's, so they are kept apart for the summary's <code>.
    for (const r of copy.rejected) infra.push({ text: `copy-out rejected (${r.reason})`, name: r.name });
    if (copy.stop) infra.push({ text: `copy-out stopped at ${copy.stop}`, name: copy.stopAt ?? null });
  }
  const verdict = { app: app.name, mode, fault, infra, builds: [], differences: [] };
  if (mode === "record") {
    for (const file of ["reference-package.json", "reference-pnpm-lock.yaml"])
      if (!fs.existsSync(path.join(out, "reference", file))) infra.push(`record wrote no ${file}`);
    verdict.class = infra.length ? "infra" : "recorded";
    return verdict;
  }
  let workload = app.workload;
  let baseline = JSON.parse(fs.readFileSync(path.join(appDir, "baseline.json"), "utf8")).unconfirmed;
  const names = mode === "swap-check" ? ["candidate", "full-install"] : builds;
  for (const name of names) {
    const report = readJson(path.join(out, `${name}.json`));
    if (name === "candidate" && report) {
      try {
        ({ workload, baseline } = applyFault(fault, {
          workload,
          baseline,
          unconfirmed: unconfirmedTests(report),
        }));
      } catch (error) {
        infra.push(error.message);
      }
    }
    verdict.builds.push(
      judgeBuild({
        name,
        exitCode: readInt(path.join(out, `${name}.exit`)),
        snapsBefore: readInt(path.join(out, `${name}.snaps-before`)) ?? 0,
        snapsAfter: readInt(path.join(out, `${name}.snaps-after`)) ?? 0,
        report,
        baseline,
        workload,
      }),
    );
  }
  if (mode === "swap-check") {
    const [a, b] = ["candidate", "full-install"].map((n) => readJson(path.join(out, `${n}.json`)));
    verdict.differences = a && b ? bucketDifferences(a, b) : [];
  }
  verdict.class = runClass(infra, verdict.builds, verdict.differences);
  return verdict;
}

// ---- summary -------------------------------------------------------------------------

/**
 * Text for the step summary: every character outside a small safe set becomes an HTML
 * entity, so no app-chosen text can open a tag, a link, a mention (@), an issue
 * reference (#), emphasis or a code span. `.`, `:` and `/` are encoded too, so no bare
 * URL or `www.` name is left for autolinking. Newlines are kept only where asked.
 */
export function escapeText(value, { max = 300, newlines = false } = {}) {
  let text = String(value);
  if (text.length > max) text = `${text.slice(0, max)}…`;
  return text.replace(/[^A-Za-z0-9 ,;=+-]/gu, (ch) =>
    newlines && ch === "\n" ? "\n" : `&#${ch.codePointAt(0)};`,
  );
}

/** App-chosen text inside <code>. */
const code = (value) => `<code>${escapeText(value)}</code>`;

const LABEL = {
  "verdict-pass": "pass",
  "verdict-fail": "FAIL",
  infra: "INFRA: no comparable result",
  recorded: "reference recorded",
};

/** The step summary for one run, from the verdict the app job wrote. */
export function renderSummary(verdict, cacheEntries) {
  const lines = [];
  const cls = Object.hasOwn(LABEL, verdict.class) ? verdict.class : "infra";
  lines.push(`## Corpus ${code(verdict.app)}: ${LABEL[cls]}`, "");
  lines.push(`Mode ${code(verdict.mode)}, fault ${code(verdict.fault)}.`, "");
  lines.push(
    cacheEntries === 0
      ? "The app job's cache save was refused: no cache entry exists under its key."
      : `FAIL: the app job's cache save left ${escapeText(cacheEntries)} entry or entries.`,
    "",
  );
  for (const problem of verdict.infra ?? [])
    lines.push(
      typeof problem === "string"
        ? `- infra: ${escapeText(problem)}`
        : `- infra: ${escapeText(problem?.text)}` +
            (problem?.name == null ? "" : ` ${code(problem.name)}`),
    );
  if (verdict.infra?.length) lines.push("");
  for (const build of verdict.builds ?? []) {
    lines.push(`### ${code(build.name)}: ${escapeText(build.class)}`, "");
    for (const problem of build.problems ?? []) lines.push(`- ${escapeText(problem)}`);
    if (build.jestPassed !== undefined) {
      lines.push(
        `- Jest passed ${escapeText(build.jestPassed)}, confirmed ${escapeText(build.confirmed)}; ` +
          `${escapeText(build.fixed?.length ?? 0)} baseline test(s) now confirmed.`,
      );
      const counts = Object.entries(build.counts ?? {});
      if (counts.length) {
        lines.push("", "| bucket | tests |", "| --- | --- |");
        for (const [bucket, n] of counts.slice(0, 200))
          lines.push(`| ${code(bucket)} | ${escapeText(n)} |`);
        if (counts.length > 200) lines.push(`| | ${escapeText(counts.length - 200)} more |`);
      }
    }
    const listed = [
      ...(build.newlyUnconfirmed ?? []).map((test) => ({ bucket: "not in the baseline", test })),
      ...(build.nonSame ?? []),
    ];
    if (listed.length) {
      lines.push("", "<details><summary>Tests</summary>", "", "| bucket | test |", "| --- | --- |");
      for (const { bucket, test } of listed.slice(0, 200))
        lines.push(`| ${code(bucket)} | ${code(test)} |`);
      if (listed.length > 200) lines.push(`| | ${escapeText(listed.length - 200)} more |`);
      lines.push("", "</details>");
    }
    lines.push("");
  }
  if (verdict.differences?.length) {
    lines.push("### Swapped and full installs differ", "");
    for (const d of verdict.differences.slice(0, 200)) lines.push(`- ${code(d)}`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

// ---- command line --------------------------------------------------------------------

async function main([command, ...args]) {
  switch (command) {
    case "inputs": {
      const lines = [];
      for (const [key, value] of [
        ["candidate", process.env.CANDIDATE ?? ""],
        ["baseline", process.env.BASELINE ?? ""],
      ]) {
        if (key === "baseline" && value === "") {
          lines.push("baseline=");
          continue;
        }
        const sha = resolveRef(value, shellGit);
        console.log(`${key}: ${value} → ${sha}`);
        lines.push(`${key}=${sha}`);
      }
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
      return 0;
    }
    case "copy-out":
      return copyOut(...args);
    case "same-deps": {
      const [installed, candidate] = args.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
      const diff = differentDependencies(installed, candidate);
      for (const line of diff) console.error(`the candidate declares other dependencies: ${line}`);
      // 3, not 1, so container.sh can tell a difference from a crash.
      return diff.length ? 3 : 0;
    }
    case "judge": {
      const [reportDir, appDir, builds, mode, fault] = args;
      const verdict = judge(reportDir, appDir, builds.split(",").filter(Boolean), mode, fault);
      fs.writeFileSync(path.join(reportDir, "verdict.json"), `${JSON.stringify(verdict, null, 1)}\n`);
      console.log(`class: ${verdict.class}`);
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `class=${verdict.class}\n`);
      return 0;
    }
    case "summary": {
      const [verdictFile, entries] = args;
      const verdict = readJson(verdictFile) ?? { app: "?", class: "infra", infra: ["no verdict.json"] };
      process.stdout.write(renderSummary(verdict, Number(entries)));
      return 0;
    }
    default:
      console.error("usage: corpus.mjs inputs | copy-out | same-deps | judge | summary");
      return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`corpus.mjs: ${error.message}`);
    process.exitCode = 1;
  }
}
