/**
 * Every write to disk in src goes through writeFileAtomically (src/atomic-write.mjs), or is
 * listed here with the reason no other thread, process or run can read it half-written.
 *
 * Each cache used to build its own temporary name. One made of a pid and a counter was the
 * same in every worker thread, so modules loaded empty on a cold cache (#1069).
 */
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const src = path.resolve(__dirname, "../src");

const EXEMPT: Record<string, string> = {
  "atomic-write.mjs": "the shared write itself",
  "cli/compare-hot-run.ts": "files in a temporary directory of its own, and one appended log",
  "cli/compare-run.ts": "files in a temporary directory of its own, and reports the user named",
  "cli/index.ts": "a config the user asked for",
  "cli/init.ts": "a config the user asked for",
  "hang-watch-setup.mjs": "one file per worker in a directory of the run's; its reader retries",
  "native/bounded-process.mjs": "a random name, created exclusively, passed on once written",
  "native/shared-resolver.mjs": "the ownership shadow log, appended to for diagnostics",
  "plugin.ts": "empties the ownership shadow log, for diagnostics",
};

const NAMES = "(?:writeFile|appendFile|copyFile|cp|rename|link|symlink)";
const WRITE = new RegExp(
  [
    `\\b${NAMES}Sync\\s*\\(`,
    `\\b(?:fs|fsp|promises)\\.${NAMES}\\s*\\(`,
    `\\bcreateWriteStream\\s*\\(`,
    `\\bopen(?:Sync)?\\s*\\([^)]*["'](?:w|a|r\\+)`,
  ].join("|"),
);

/** The source without its comments, which may name these calls. */
const code = (file: string) =>
  fs
    .readFileSync(path.join(src, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const writers = fs
  .readdirSync(src, { recursive: true, encoding: "utf8" })
  .map((file) => file.split(path.sep).join("/"))
  .filter((file) => /\.(?:mjs|cjs|js|tsx?)$/.test(file) && WRITE.test(code(file)))
  .sort();

it("writes files only through writeFileAtomically, or for a stated reason", () => {
  expect(
    writers.filter((file) => !(file in EXEMPT)),
    "use writeFileAtomically (src/atomic-write.mjs), or say in EXEMPT why nothing can read the file half-written",
  ).toEqual([]);
});

it("lists no file that no longer writes", () => {
  expect(Object.keys(EXEMPT).filter((file) => !writers.includes(file))).toEqual([]);
});
