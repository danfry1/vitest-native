/**
 * React Native runs again for every file on a hot worker. An ES `import` of it, from a
 * test (`react-native/Libraries/...`) or from an ES module library, used to keep the
 * first file's module: events emitted through React Native were not heard, and an earlier
 * file's listeners were still attached (#1059). Also run with freshRuntime, and per file,
 * where it always held.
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
  ["hot", HOT],
  ["hot, freshRuntime", "hotRuntime: { allowUnboundedMemory: true, freshRuntime: true }"],
  ["per file", "hotRuntime: false"],
])(
  "%s: every import of React Native is the running file's",
  (_, replace) => {
    const { status, output } = runApp("hot-react-native-imports", {
      from,
      edits: [{ file: "vitest.config.mts", find: HOT, replace }],
    });
    expect(status, output).toBe(0);
    expect(output).toMatch(/Tests\s+12 passed \(12\)/);
  },
  150_000,
);
