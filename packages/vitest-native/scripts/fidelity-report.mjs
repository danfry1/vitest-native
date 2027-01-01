// Fidelity report pipeline: turn the behavioral cross-check into a published,
// self-updating proof of mock-vs-real-React-Native parity.
//
// It runs the cross-check (scripts/crosscheck.mjs), reads the combined report it
// writes to crosscheck/.out/report.json, and regenerates two COMMITTED artifacts:
//   1. crosscheck/fidelity-badge.json — a shields.io endpoint badge (live count).
//   2. website/guide/fidelity.md      — the published fidelity page (full corpus
//      table + summary + honest known-differences ledger).
//
// The published probe count therefore comes from the actual corpus, never a
// hand-typed number, so it cannot drift as probes are added.
//
// Usage: `bun run fidelity:report` (or `node scripts/fidelity-report.mjs`).
// Pass `--no-run` to render from the existing .out/report.json without re-running
// the cross-check (faster when iterating on the page format).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "./structural-scorecard.mjs";
import { cliArguments } from "./support/arguments.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(root, "..", "..");
const reportPath = path.join(root, "crosscheck", ".out", "report.json");
const badgePath = path.join(root, "crosscheck", "fidelity-badge.json");
const knownDiffsPath = path.join(root, "crosscheck", "known-differences.json");
const pagePath = path.join(repoRoot, "website", "guide", "fidelity.md");

// A non-zero cross-check exit means EITHER a probe diverged OR the suite itself
// exited non-zero while probes still matched (crosscheck.mjs's `!native.ok` guard
// — an unhandled rejection, a throwing hook, a worker teardown error). Both must
// fail this gate, so the subprocess status is propagated at the end; rendering
// still proceeds so the page reflects whatever was captured. fidelity:check is
// therefore a strict superset of `crosscheck` (the gate it replaces in CI).
const options = cliArguments(
  { script: "fidelity-report.mjs", flags: ["no-run", "check", "allow-corpus-shrink"] },
  "fidelity-report.mjs [--no-run] [--check] [--allow-corpus-shrink]",
).values;

let crosscheckFailed = false;
if (!options["no-run"]) {
  console.log("── running cross-check to refresh report data ──");
  const res = spawnSync(process.execPath, [path.join(root, "scripts", "crosscheck.mjs")], {
    cwd: root,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    if (!fs.existsSync(reportPath)) {
      console.error("✗ cross-check did not produce a report — failing.");
      process.exit(1);
    }
    crosscheckFailed = true;
    console.warn("\n⚠ cross-check exited non-zero — this run will fail after rendering.\n");
  }
}

if (!fs.existsSync(reportPath)) {
  console.error(`✗ no report at ${reportPath} — run without --no-run first.`);
  process.exit(1);
}
const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
const { summary, probes } = report;
if (!summary?.total) {
  console.error("✗ report has zero probes — the cross-check likely failed to run.");
  process.exit(1);
}

// The corpus size is a ratchet, not just a number to re-render. Probes can stop
// registering silently — a throwing import, a helper that returns early, a
// `describe` that never runs — and the arithmetic downstream stays honest while
// the evidence behind it disappears: 12/12 is still "100%", still brightgreen.
// Comparing the artifacts for equality catches the change but reports it as
// staleness, and the remedy it prints ("regenerate and commit") is exactly the
// action that republishes the smaller corpus as a passing result. So a shrink is
// treated as a regression here and has to be acknowledged explicitly. Growth
// needs no ceremony. The committed badge is the floor, which keeps the ratchet in
// the same artifact the page publishes rather than in a second file that could
// drift away from it.
const ALLOW_SHRINK_FLAG = "--allow-corpus-shrink";
function committedProbeCount() {
  try {
    const badge = JSON.parse(fs.readFileSync(badgePath, "utf8"));
    const matched = /(\d+)\s*\/\s*(\d+)\s+probes/.exec(badge.message ?? "");
    return matched ? Number(matched[2]) : null;
  } catch {
    return null; // No committed badge yet (first run) — nothing to ratchet against.
  }
}
const floor = committedProbeCount();
if (floor !== null && summary.total < floor && !options["allow-corpus-shrink"]) {
  console.error(
    `✗ the cross-check corpus shrank: ${summary.total} probes ran, but ${floor} are published.\n` +
      `  ${floor - summary.total} probe(s) stopped reporting. This is a loss of evidence, not stale\n` +
      "  artifacts — regenerating would republish the smaller corpus as a passing result.\n\n" +
      "  Check for a probe that throws on import, a skipped block, or a helper returning early:\n" +
      "      bun run crosscheck\n\n" +
      `  If probes were retired deliberately, rerun with ${ALLOW_SHRINK_FLAG} to lower the floor.`,
  );
  process.exit(1);
}

const allMatch = summary.matching === summary.total;
// In --check mode the artifacts are rendered and compared to what's committed,
// but never written; a difference exits non-zero. This is the CI drift guard:
// it proves the published page/badge still match the live corpus.
const checkOnly = Boolean(options.check);

// Derive the CI version range from the matrix workflow (the source of truth) so
// the published page can never disagree with what CI actually gates.
function ciReactNativeRange() {
  try {
    // The one definition native-rn-matrix.yml runs (.github/scripts/rn-matrix.mjs).
    const { rn: versions = [] } = JSON.parse(
      fs.readFileSync(path.join(repoRoot, ".github", "rn-matrix.json"), "utf8"),
    );
    if (versions.length >= 2) return `${versions[0]}–${versions[versions.length - 1]}`;
    if (versions.length === 1) return versions[0];
  } catch {}
  return null;
}
const ciRange = ciReactNativeRange();
const ciLine = ciRange
  ? `CI runs the same corpus across **React Native ${ciRange}** on every commit to main.`
  : `CI runs the same corpus across every supported React Native version on every commit to main.`;

// --- 1. Badge (shields.io endpoint schema) ---
// What the corpus does NOT reach. A count of matching probes says nothing about how
// much of the mock those probes touch, and the answer was a third of the API surface —
// a reader seeing a long table of ticks would reasonably assume more. Computed here, so
// the number moves when the corpus does instead of going stale in prose.
function surfaceCoverage() {
  // Code only: a name in a comment is not a comparison.
  const corpus = stripComments(
    fs.readFileSync(path.join(root, "crosscheck", "crosscheck.test.tsx"), "utf8"),
  );
  const listing = (dir, skip) =>
    fs
      .readdirSync(path.join(root, "src", "mocks", dir))
      .filter((f) => f !== "index.ts" && !skip.test(f))
      .map((f) => f.replace(/\.tsx?$/, ""))
      // Directory order is the filesystem's, not a promise. macOS returns these in
      // ASCII order (uppercase first) and Windows orders case-insensitively, so an
      // unsorted listing rendered a different page per platform and the freshness
      // check failed on Windows alone.
      .sort();
  const referenced = (name) =>
    new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(corpus);
  const measure = (names) => {
    const hit = names.filter(referenced);
    return {
      total: names.length,
      covered: hit.length,
      missing: names.filter((n) => !referenced(n)),
    };
  };
  return {
    apis: measure(listing("apis", /^$/)),
    components: measure(listing("components", /^(pressableHost|disabled)\./)),
  };
}
const coverage = surfaceCoverage();

const badge = {
  schemaVersion: 1,
  label: "RN fidelity",
  message: `${summary.matching}/${summary.total} probes`,
  color: allMatch ? "brightgreen" : "red",
};
const badgeContent = `${JSON.stringify(badge, null, 2)}\n`;

// --- 2. Page ---
const knownDiffs = fs.existsSync(knownDiffsPath)
  ? JSON.parse(fs.readFileSync(knownDiffsPath, "utf8"))
  : [];

// The page is built by VitePress, which parses Markdown as Vue: a bare `<Tag>`
// in free text is read as an (unclosed) HTML element and breaks the build, `|`
// breaks table columns, and `{{ }}` is Vue interpolation. Probe names/reasons
// and known-difference text come from the corpus, so escape those hazards in
// any cell rendered as free text (not inside a code span).
const cell = (s) =>
  String(s ?? "")
    // Backslashes first — escaping them after the fact would re-arm the very
    // characters the later replacements neutralize (CodeQL js/incomplete-sanitization).
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\{\{/g, "&#123;&#123;")
    .replace(/\}\}/g, "&#125;&#125;");

const probeRows = probes
  .map((p) => `| \`${p.name}\` | ${p.match ? "✅ match" : `❌ ${cell(p.reason ?? "diverged")}`} |`)
  .join("\n");

const knownDiffRows = knownDiffs.length
  ? knownDiffs.map((d) => `| ${cell(d.area)} | ${cell(d.difference)} | ${cell(d.why)} |`).join("\n")
  : "| _none recorded_ | | |";

const page = `<!--
  GENERATED FILE — do not edit by hand.
  Regenerate with \`bun run fidelity:report\`. Source: the behavioral cross-check
  corpus (packages/vitest-native/crosscheck/) and known-differences.json.
-->
# Fidelity report

The \`mock\` engine is a reimplementation of React Native, so it could in principle
drift from real RN. vitest-native guards against that with a **behavioral
cross-check**: a corpus of probes runs the *same* assertions under the mock engine
**and** under real React Native, and any divergence fails CI. This page is
generated from the corpus itself, so the numbers below are exactly what ships.

## Summary

- **${summary.matching} / ${summary.total} probes** match between the mock engine and real React Native${report.reactNativeVersion ? ` (this page was generated against React Native ${report.reactNativeVersion})` : ""}.
- ${ciLine}
- Per-version results straight from the CI matrix: [Fidelity Matrix](/guide/fidelity-matrix).
- Reproduce it yourself: \`bun run crosscheck\`.

### What this number covers

A matching probe count says how many comparisons pass, not how much of the mock they
reach. The corpus reaches ${coverage.apis.covered} of ${coverage.apis.total} mocked APIs and ${coverage.components.covered} of ${coverage.components.total} mocked components. The rest are not compared against real React Native at all — they are not known to differ, they are simply unmeasured.

Not reached by any probe:

- APIs: ${coverage.apis.missing.join(", ") || "(none)"}
- Components: ${coverage.components.missing.join(", ") || "(none)"}

The \`native\` engine needs no cross-check — it *is* real React Native.

## Probes

Each probe renders or exercises a real behavior (queries, presses, text input,
lists, scrolling, modals, and core API values) and compares the observable result
across both engines.

| Probe | Result |
| --- | --- |
${probeRows}

## Not gated by the cross-check

Some behaviors are deliberately left out of the gated corpus above because they
vary by React Native version, test environment, or device — a single fixed value
can't be correct for all of them, so pinning one would make the cross-check lie.
They are documented here rather than hidden.

| Area | Behavior | Why it isn't gated |
| --- | --- | --- |
${knownDiffRows}
`;

// Write the artifacts, or in --check mode compare them and report any drift.
const artifacts = [
  { label: "badge", file: badgePath, content: badgeContent },
  { label: "page", file: pagePath, content: page },
];
const drifted = [];
for (const { label, file, content } of artifacts) {
  if (checkOnly) {
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    if (current !== content) drifted.push({ label, file });
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

if (checkOnly) {
  if (drifted.length) {
    console.error(
      `✗ fidelity artifacts are stale — run \`bun run fidelity:report\` and commit:\n` +
        drifted.map((d) => `    ${path.relative(repoRoot, d.file)}`).join("\n"),
    );
    process.exit(1);
  }
  console.log(`✓ fidelity artifacts are up to date (${badge.message})`);
} else {
  console.log(`\n✓ fidelity report rendered`);
  console.log(`  badge: ${path.relative(repoRoot, badgePath)} (${badge.message})`);
  console.log(`  page:  ${path.relative(repoRoot, pagePath)}`);
}
// Fail on a probe divergence (!allMatch) OR any other non-zero cross-check exit.
if (!allMatch || crosscheckFailed) process.exit(1);
