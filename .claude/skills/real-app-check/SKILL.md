---
name: real-app-check
description: Run a third-party React Native app's tests under a vitest-native build and compare them with the last release. Use before reporting how a build does on a real app, or when a real app starts failing.
---

# Check a real app

The rules this follows are in `agents/lanes/evidence.md`; this is the order to apply them in.

1. **Work in a hardened container,** never on the host: no network except the package
   registry, the app's source mounted read-only, and no host credentials (no SSH keys, tokens
   or npm login). Run the steps below in a throwaway copy inside it.
2. **Check the lockfile against the release-age floor, then install it frozen.** A frozen
   install takes the lockfile's versions as they are, so the floor (7 days,
   `scripts/release-age.mjs`) does not apply to it; check it yourself first. A lockfile holds
   only versions published before it was committed, so if
   `git log -1 --format=%cI -- <lockfile>` is at least 7 days ago, it clears the floor. If it
   is newer, use an older commit of the app, or stop. Never lower the floor. Then install
   with the installer the lockfile belongs to: `npm ci` (`package-lock.json`),
   `yarn install --frozen-lockfile` or, from Yarn 2, `--immutable` (`yarn.lock`),
   `pnpm install --frozen-lockfile` (`pnpm-lock.yaml`), `bun install --frozen-lockfile`
   (`bun.lock`).
3. **Audit the app's Jest setup.** List its mocks, `moduleNameMapper` entries, setup files
   and shims, and carry each across before comparing. A failure caused by a missing mock is
   the setup's, not the build's.
4. **Run each side from a packed tarball:** the last release and the build under test, each
   in its own fresh copy of the app.
5. **Prove the runs execute the same tests.** Between the release and the build, compare the
   `Test Files` and `Tests` lines. Against Jest, which prints `Test Suites:` instead, compare
   the file lists from `jest --listTests` and `vitest list --filesOnly`, made relative to the
   app's root first (Jest prints absolute paths). A run that collected fewer tests is not a
   pass.
6. **Interleave rounds and keep the raw output** (`perf-measurement`, steps 1 and 2), with
   the app's commit and both vitest-native versions. The app's own Jest run is the control;
   plain Vitest is the control only for a suite that runs without vitest-native.
7. **Explain every pass→fail** by the rule in the evidence lane's "Invariants", checking a
   declared deviation against `crosscheck/known-differences.json`. Anything else is a bug:
   follow `fix-a-bug`.
8. **Report the result as `docs-claims` step 3 says.**
