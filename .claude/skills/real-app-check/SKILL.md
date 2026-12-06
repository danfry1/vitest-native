---
name: real-app-check
description: Run a third-party React Native app's tests under a vitest-native build and compare them with the last release. Use before reporting how a build does on a real app, or when a real app starts failing.
---

# Check a real app

The rules this follows are in `agents/lanes/evidence.md`; this is the order to apply them in.

1. **Work in a hardened container,** never on the host: no network except the package
   registry, the app's source mounted read-only, and no host credentials (no SSH keys, tokens
   or npm login). Run the steps below in a throwaway copy inside it.
2. **Install from the app's own lockfile, with the release-age floor.** Copy
   `minimumReleaseAge` from the repository's `bunfig.toml` into the app's `bunfig.toml`, and
   install frozen from the app's lockfile, so the app runs on the dependency tree its Jest
   results came from. If the floor trips, stop.
3. **Audit the app's Jest setup.** List its mocks, `moduleNameMapper` entries, setup files
   and shims, and carry each across before comparing. A failure caused by a missing mock is
   the setup's, not the build's.
4. **Run each side from a packed tarball:** the last release and the build under test, each
   in its own fresh copy of the app.
5. **Prove the runs execute the same tests.** Between the release and the build, compare the
   `Test Files` and `Tests` lines. Against Jest, which prints `Test Suites:` instead, compare
   the file lists (`jest --listTests` and `vitest list --filesOnly`). A run that collected
   fewer tests is not a pass.
6. **Interleave rounds and keep the raw output** (`perf-measurement`, steps 1 and 2), with
   the app's commit and both vitest-native versions. The app's own Jest run is the control;
   plain Vitest is the control only for a suite that runs without vitest-native.
7. **Explain every pass→fail** by the rule in the evidence lane's "Invariants", checking a
   declared deviation against `crosscheck/known-differences.json`. Anything else is a bug:
   follow `fix-a-bug`.
8. **Report the result as `docs-claims` step 3 says.**
