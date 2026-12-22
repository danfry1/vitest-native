/**
 * React Native runs again for every file on a hot worker. An ES `import` of it, from a
 * test (`react-native/Libraries/...`) or from an ES module library, used to keep the
 * first file's module: events emitted through React Native were not heard, and an earlier
 * file's listeners were still attached (#1059). The app also has three .mjs libraries
 * the engine compiles, whose imports, spies, jest.mock, import() and `export *` are held to
 * the same. Every name of React Native's index reaches both kinds of library (#1064). Also
 * run with freshRuntime, and per file.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { runApp } from "./support/run-app";

const from = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures/hot-react-native-imports",
);
const HOT = "hotRuntime: { allowUnboundedMemory: true }";

it.each([
  ["hot", HOT, /Tests\s+30 passed \(30\)/],
  [
    "hot, freshRuntime",
    "hotRuntime: { allowUnboundedMemory: true, freshRuntime: true }",
    /Tests\s+30 passed \(30\)/,
  ],
  // The two module counts are for a hot worker.
  ["per file", "hotRuntime: false", /Tests\s+28 passed \| 2 skipped \(30\)/],
])(
  "%s: every import of React Native is the running file's",
  (_, replace, counts) => {
    const { status, output } = runApp("hot-react-native-imports", {
      from,
      edits: [{ file: "vitest.config.mts", find: HOT, replace }],
    });
    expect(status, output).toBe(0);
    expect(output).toMatch(counts);
  },
  150_000,
);
