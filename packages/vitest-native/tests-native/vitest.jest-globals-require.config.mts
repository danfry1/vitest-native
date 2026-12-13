// require('@jest/globals') under jest-compat, set up as `vitest-native migrate` writes a
// config, under each engine (`--mode native` or `--mode mock`).
import "./support/fresh-dist.mts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { reactNative } from "../dist/index.mjs";
import { jestCompatAliases, jestMockTransform } from "../dist/jest-compat.mjs";
import { OTHER_FIXTURES_MOCKS } from "./support/fixture-mocks.mts";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  if (mode !== "native" && mode !== "mock") {
    throw new Error(`run with --mode native or --mode mock (got '${mode}')`);
  }
  return {
    plugins: [reactNative({ engine: mode, hotRuntime: false }), jestMockTransform(OTHER_FIXTURES_MOCKS)],
    resolve: {
      alias: [
        ...Object.entries(jestCompatAliases()).map(([find, replacement]) => ({ find, replacement })),
        // Aliases as migrate writes them from moduleNameMapper, for jest.requireActual
        // (aliases.test.js): a RegExp entry, and two string entries where the first that
        // matches wins, as in Vite's alias plugin (#978); one whose `find` and replacement
        // both end in `/`, which Vite trims; and a relative replacement, which resolves
        // against the importer.
        { find: /^#a978-node\/(.*)$/, replacement: `${path.resolve(here, "fixtures/alias-978/node/regex-target")}/$1` },
        { find: "@a978-node", replacement: path.resolve(here, "fixtures/alias-978/node/str-short") },
        { find: "@a978-node/deep", replacement: path.resolve(here, "fixtures/alias-978/node/str-long") },
        { find: "~a978-node/", replacement: `${path.resolve(here, "fixtures/alias-978/node/slash-target")}/` },
        { find: "rel-a978-node", replacement: "./rel" },
      ],
    },
    test: {
      globals: true,
      environment: "node",
      setupFiles: [path.resolve(here, "../dist/jest-compat/setup.mjs")],
      include: ["tests-native/jest-globals-require/*.test.js"],
    },
  };
});
