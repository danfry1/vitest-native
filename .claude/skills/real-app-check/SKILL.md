---
name: real-app-check
description: Run a third-party React Native app's tests under a vitest-native build and compare them with the last release. Use before reporting how a build does on a real app, or when a real app starts failing.
---

# Check a real app

The rules this follows are in `agents/lanes/evidence.md`; this is the order to apply them in.

1. **Work in a hardened container,** never on the host: no network except the package
   registry, the app's source mounted read-only, and no host credentials (no SSH keys, tokens
   or npm login). Run the steps below in a throwaway copy inside it.
2. **Run the floor check on the app's lockfile, then install frozen from it** with the app's
   own installer. If the app has no lockfile, stop.
   - **The floor check:** every `name@version` resolved in the copy's lockfile is at least 7
     days old (`scripts/release-age.mjs`) by its entry in `npm view <name> time --json`. If
     any is younger, or any cannot be listed and checked, stop. Never lower the floor. This
     check is what holds the floor, whatever the installer or its version.
3. **Audit the app's Jest setup.** List its mocks, `moduleNameMapper` entries, setup files
   and shims, and carry each across before comparing. A failure caused by a missing mock is
   the setup's, not the build's.
4. **Add each side to its own fresh copy, with the app's installer:** the last release
   (`npm pack vitest-native@<version>`) or the build under test (`bun run build`, then `npm pack`
   in `packages/vitest-native`), plus the same exact `vite` and `vitest` versions in both
   copies, chosen to pass the floor check. Applying the floor settings from
   `scripts/release-age.mjs` while adding helps; then run the floor check again before any
   test runs. The container limits what a too-new package's install script could do first.
5. **Prove the runs execute the same tests.** Between the release and the build, compare the
   `Test Files` and `Tests` lines. Against Jest, which prints `Test Suites:` instead, compare
   the file lists from `jest --listTests` and `vitest list --filesOnly`, made relative to the
   app's root first (Jest prints absolute paths). A run that collected fewer tests is not a
   pass.
6. **Interleave rounds and keep the raw output** (`perf-measurement`, steps 1 and 2), with
   the app's commit, both vitest-native versions and the `vite` and `vitest` pins. The app's
   own Jest run is the control; plain Vitest is the control only for a suite that runs
   without vitest-native.
7. **Explain every pass→fail** by the rule in the evidence lane's "Invariants", checking a
   declared deviation against `crosscheck/known-differences.json`. Anything else is a bug:
   follow `fix-a-bug`.
8. **Report the result as `docs-claims` step 3 says.**
