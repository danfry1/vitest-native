---
name: real-app-check
description: Run a third-party React Native app's tests under a vitest-native build and compare them with the last release. Use before reporting how a build does on a real app, or when a real app starts failing.
---

# Check a real app

The rules this follows are in `agents/lanes/evidence.md`; this is the order to apply them in.

1. **Work in a hardened container,** never on the host: no network except the package
   registry, the app's source mounted read-only, and no host credentials (no SSH keys, tokens
   or npm login). Run the steps below in a throwaway copy inside it.
2. **Check the lockfile against the release-age floor, then install it frozen.** If the app
   has no lockfile, stop. A frozen install may not enforce the floor (7 days,
   `scripts/release-age.mjs`), so check it first: for each resolved `name@version` in the
   lockfile, `npm view <name> time --json` lists every version's publish time. If any locked
   version is younger than the floor, or you cannot list and check them all, stop. Never
   lower the floor. Then install with the lockfile's own installer: `npm ci`
   (`package-lock.json`, `npm-shrinkwrap.json`), `yarn install --frozen-lockfile` or, from
   Yarn 2, `--immutable` (`yarn.lock`), `pnpm install --frozen-lockfile` (`pnpm-lock.yaml`),
   `bun install --frozen-lockfile` (`bun.lock`, `bun.lockb`).
3. **Audit the app's Jest setup.** List its mocks, `moduleNameMapper` entries, setup files
   and shims, and carry each across before comparing. A failure caused by a missing mock is
   the setup's, not the build's.
4. **Run each side from a packed tarball:** the last release and the build under test, each
   in its own fresh copy of the app. Adding the tarball resolves its dependencies and peers
   (Vite, Vitest) from the registry, so add them under the floor `scripts/release-age.mjs`
   sets: npm with `npm_config_before` set to 7 days ago, pnpm (10.16 or later) with
   `npm_config_minimum_release_age=10080`, bun with `--minimum-release-age=604800`. Yarn has
   no floor here: add them with npm or bun under the floor, or stop.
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
