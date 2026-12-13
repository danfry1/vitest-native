// A regex `resolve.alias`, the shape Jest's `moduleNameMapper` migrates to. Node-owned
// requests and jest.requireActual take these aliases as imports do (#978).
// `--mode ownership` runs the same files with experimental.ownershipModel, plus the
// requireActual that only the flag's single alias record can answer.
import "./support/fresh-dist.mts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { reactNative } from "../dist/index.mjs";
import { jestMockTransform } from "../dist/jest-compat.mjs";
import { OTHER_FIXTURES_MOCKS } from "./support/fixture-mocks.mts";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => ({
  plugins: [
    reactNative({
      ownership: "error",
      engine: "native",
      hotRuntime: false,
      ...(mode === "ownership" ? { experimental: { ownershipModel: "resolver" as const } } : {}),
    }),
    jestMockTransform(OTHER_FIXTURES_MOCKS),
  ],
  resolve: {
    alias: [
      {
        find: /^@partial-mock\/(.*)$/,
        replacement: `${path.resolve(here, "fixtures/partial-mock")}/$1`,
      },
      // A string alias, the shape tsconfig `paths` migrate to (partial-mock-string.test.ts).
      { find: "@partial-mock-string", replacement: path.resolve(here, "fixtures/partial-mock") },
      // Node-owned requests take the aliases Vite's do, in Vite's order (#978;
      // node-aliases.test.ts): the NodeNext mapper Jest projects use, a RegExp alias for
      // bare requests, two string aliases where the first match, not the longest, wins, one
      // whose `find` and replacement both end in `/` (Vite trims both), and a relative
      // replacement, which resolves against the importer.
      { find: /^(\.{1,2}\/.*)\.js$/, replacement: "$1" },
      { find: /^#a978-(node|vite)\/(.*)$/, replacement: `${path.resolve(here, "fixtures/alias-978")}/$1/regex-target/$2` },
      ...(["node", "vite"] as const).flatMap((side) => [
        { find: `@a978-${side}`, replacement: path.resolve(here, `fixtures/alias-978/${side}/str-short`) },
        { find: `@a978-${side}/deep`, replacement: path.resolve(here, `fixtures/alias-978/${side}/str-long`) },
        { find: `~a978-${side}/`, replacement: `${path.resolve(here, `fixtures/alias-978/${side}/slash-target`)}/` },
        { find: `rel-a978-${side}`, replacement: "./rel" },
      ]),
    ],
  },
  test: {
    environment: "node",
    globals: true,
    setupFiles: [path.resolve(here, "../dist/jest-compat/setup.mjs")],
    // Relative: an absolute include is a glob that matches nothing on Windows (see
    // vitest.advice.config.mts).
    include: ["tests-native/regex-alias/*.test.ts"],
    exclude: mode === "ownership" ? [] : ["tests-native/regex-alias/*.ownership.test.ts"],
  },
}));
