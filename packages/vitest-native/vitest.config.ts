import { defineConfig, configDefaults } from "vitest/config";
import { reactNative } from "./src/index.js";

export default defineConfig({
  // Pinned to mock: this suite asserts mock-engine behavior. Diagnostics are
  // covered separately; keeping them off avoids repeating setup logs per worker.
  plugins: [reactNative({ engine: "mock" })],
  test: {
    // A temporary root per run, removed afterwards; then React Native's registry,
    // built once before any worker starts (see each file).
    globalSetup: ["./tests/support/temp-root.global.ts", "./tests/support/registry-warm.global.ts"],
    // Records whether presets finished preparing before user setup files run
    // (skia-preset.test.tsx).
    setupFiles: [
      "./tests/support/registry-wait.setup.ts",
      "./tests/support/preset-readiness.setup.ts",
    ],
    // Setup shared by a file (a scratch git repository, a compile) starts processes, which a
    // busy Windows runner can take longer than the default 10 s over. A stuck one still fails
    // here, well before the job's own limit.
    hookTimeout: 60_000,
    // Tests here start processes and compile too, and on a busy Windows runner one has taken
    // 6.5 s, over Vitest's default 5 s. On CI a test that uses more than 60% of this limit is
    // reported (scripts/ci/timeout-margin-reporter.mjs).
    testTimeout: 30_000,
    // The native-engine suite (tests-native/) runs under its own config via
    // `test:native`; never run it under the default mock engine. `.tmp-spike*`
    // are scratch spikes that ship with their own setup. `crosscheck/**` runs only
    // via the differential orchestrator (`crosscheck`), which executes it under BOTH
    // engines — it must not run as part of the single-engine mock suite.
    // `consumer-tests/**` are copied into isolated projects and tested from the
    // packed tarball; running them here would use this repository's config.
    // `validation/**` is the idiomatic hot-parity oracle — it runs only via its
    // own native-engine configs (and `validate:hot-parity`), never the mock gate.
    // `ecosystem-probe/**` installs popular third-party packages into its own
    // project and runs from the packed tarball on a schedule; those packages are
    // not installed here, so globbing it into this suite fails to resolve them.
    // `tests/**/*.e2e.test.ts` run Vitest itself per test; they have their own config
    // (vitest.e2e.config.ts, `test:e2e`).
    exclude: [
      ...configDefaults.exclude,
      "tests-native/**",
      ".tmp-spike*/**",
      "crosscheck/**",
      "consumer-tests/**",
      "validation/**",
      "ecosystem-probe/**",
      "tests/**/*.e2e.test.ts",
    ],
  },
});
