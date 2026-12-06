---
name: real-app-check
description: Run a third-party React Native app's tests under a vitest-native build and compare them with the last release. Use before reporting how a build does on a real app, or when a real app starts failing.
---

# Check a real app

1. **Run third-party apps only in the hardened container,** never on the host. Install with
   the release-age floor on (`scripts/scratch-install.mjs` applies it); if the floor trips,
   stop. Never lower it.
2. **Audit the app's Jest setup first.** List its mocks, `moduleNameMapper` entries, setup
   files and shims, and carry each across before comparing. A failure caused by a missing
   mock is the setup's, not the build's.
3. **Test a packed tarball, not a workspace link.** Compare the build with the last release,
   installed the same way into a fresh throwaway copy of the app for each side.
4. **Prove both runs execute the same tests.** Compare the `Test Files` and `Tests` lines and
   the list of test files. A run that collected fewer tests is not a pass.
5. **Interleave rounds.** Alternate release and build, at least three rounds each, with a
   plain-Vitest or Jest control. Timings stay tripwires (see `perf-measurement`).
6. **Keep the raw output** of every round, with the app's commit, both vitest-native versions
   and the command, unflattering rounds included.
7. **Explain every pass→fail.** The only acceptable explanations are Jest's own behaviour or
   a declared deviation listed in `crosscheck/known-differences.json` (ADR 0002). Anything
   else is a bug: follow `fix-a-bug`.
8. **Report pass counts as observations, not capability** (see `docs-claims`).
