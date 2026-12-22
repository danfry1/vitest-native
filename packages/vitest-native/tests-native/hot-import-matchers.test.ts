/**
 * Matchers a library adds when it is imported must be there in every file that imports it,
 * though the hot runtime clears what a test file adds (#808). Some libraries run once per
 * worker, so nothing adds theirs again: a React Native Testing Library only a nested
 * package has, and an ES module reached through `require()`. Three files of each kind on
 * one worker, and per file.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { runApp } from "./support/run-app";

const from = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures/hot-import-matchers",
);
const HOT = "hotRuntime: { allowUnboundedMemory: true, esmGeneration: true }";
const RNTL = "node_modules/@testing-library/react-native";

it.each([
  ["hot", HOT, [], 24],
  ["hot, freshRuntime", HOT.replace("esmGeneration", "freshRuntime"), [], 24],
  // ES modules then run once per worker, so no matcher is cleared.
  ["hot, no ESM generations", HOT.replace("true }", "false }"), ["**/leak-*"], 18],
  ["per file", "hotRuntime: false", [], 24],
])(
  "%s: every file has the matchers its imports add",
  (_, replace, exclude, count) => {
    const { status, output } = runApp("hot-import-matchers", {
      from,
      edits: [
        { file: "vitest.config.mts", find: HOT, replace },
        {
          file: "vitest.config.mts",
          find: "exclude: []",
          replace: `exclude: ${JSON.stringify(exclude)}`,
        },
      ],
      prepare: (root) => {
        const nested = path.join(root, "packages/app", RNTL);
        fs.mkdirSync(path.dirname(nested), { recursive: true });
        fs.renameSync(path.join(root, RNTL), nested);
      },
    });
    expect(status, output).toBe(0);
    expect(output).toMatch(new RegExp(`Tests\\s+${count} passed \\(${count}\\)`));
  },
  150_000,
);
