---
name: real-app-check
description: Run a third-party React Native app's tests under a vitest-native build and compare them with the last release. Use before reporting how a build does on a real app, or when a real app starts failing.
---

# Check a real app

The rules this follows are in `agents/lanes/evidence.md`; this is the order to apply them in.

1. **Work in a hardened container,** never on the host: no network except the package
   registry, the app's source mounted read-only, and no host credentials (no SSH keys, tokens
   or npm login). Run the steps below in a throwaway copy inside it.
2. **Run the floor check on the app's lockfile, then install frozen from it.** No lockfile:
   stop. The installer's version (`packageManager`, or what corepack or you install) passes
   the check first, or stop. Every install and add keeps install scripts off, as
   `scripts/release-age.mjs` requires for unaged packages: `npm ci`, `pnpm install
   --frozen-lockfile`, `yarn install --frozen-lockfile` (Yarn 1) or `bun install
   --frozen-lockfile` with `--ignore-scripts`; Yarn 2+: `YARN_ENABLE_SCRIPTS=false yarn
   install --immutable` (the app's own workspace postinstall still runs). Run any script a
   test needs by hand, after the check.
   - **The floor check:** every npm-registry entry in the lockfile is at least 7 days old
     (`scripts/release-age.mjs`) by `npm view <name> time --json` (an alias's real name). The
     vitest-native tarball and the app's own workspaces are exempt; stop on any other git,
     URL, `file:` or `link:` entry, any younger version or any entry you cannot check. Never lower the floor.
3. **Audit the app's Jest setup.** List its mocks, `moduleNameMapper` entries, setup files
   and shims, and carry each across before comparing. A failure caused by a missing mock is
   the setup's, not the build's.
4. **Copy the step-2 copy once per side,** after its check and install, and add with the
   app's installer the last release (`npm pack vitest-native@<version>`) or the build
   (`bun run build`, then `npm pack` in `packages/vitest-native`), plus the same exact `vite`
   and `vitest` versions in both. Add under the floor so the check can pass: npm with
   `npm_config_before`, pnpm 10.16+ with `npm_config_minimum_release_age`, Bun with
   `--minimum-release-age` (`scripts/release-age.mjs`), Yarn with `npmMinimalAgeGate` where its version has it.
   Run the floor check again before any test runs; it stays the authority.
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
