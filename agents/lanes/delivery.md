# Lane: delivery

CI, scripts, dependencies, the build, changesets and releasing. This lane owns the hotspot files `package.json` and `bun.lock`. **Never run it alongside another dependency change.**

**Where to look:**
- `.github/workflows/`: `ci.yml`, `scorecard.yml`, `bug-museum.yml`, `config-axis-matrix.yml`, `release.yml`
- `scripts/` (`check-changeset.mjs`, `verbatim-runtime.mjs`) and `/.github/scripts/classify-change.mjs`
- `package.json`, `tsdown.config.ts`, `package-budget.json`

## Invariants
- **At most 2 runtime dependencies** (`flow-remove-types`, `magic-string`). (ADR 0017)
- **Every `test:*`, `validate:*` and `check:*` script is wired into a workflow,** or allowlisted with a delete date. (ADR 0002)
- **Nothing is ever fetched at run time.** (ADR 0017)

## Settled decisions
- **Required check names never change.**
- **No new third-party Actions.**
- **The publish job holds the only token,** and installs from the lockfile only, with `--ignore-scripts`.
- **A 7-day release-age floor applies everywhere,** with syncpack keeping fixture ranges aligned.
- **Tags come only from `main`,** so the next minor waits for the patch tag. A freeze admits only tests, CI and docs.
- **A changed default or behaviour ships as a minor,** with a changeset whose lead starts with "Behaviour change:". A raised requirement (Node, Vitest, React) or a removed API starts with "Breaking:". A minor release also adds a release page under `website/releases/`.
- **Credit external contributors** with a final changeset line: `Thanks @handle for … (#N).` Never name private reporters.

## Conventions
- **Build with `bun run build`.** It runs `bun --bun tsdown`, then copies the static types and writes the build stamp.
- **Pin npm through the setup action,** never with `npm install -g` in a workflow.
- **A real app's code runs only in the containers `validation/corpus/host.sh` starts** (`corpus.yml`), with the flags and read-only mounts `tests/corpus-ci.test.ts` pins; its output comes back only through `corpus.mjs copy-out`. A workflow with `cache-mode: none` may try a cache save only to show it refused (`tests/ci-caches.test.ts`).
- **Only `main` saves caches.** The setup action only restores them; a job that uses it passes its own `cache-scope` and ends with `./.github/actions/save-caches` (`tests/ci-caches.test.ts`).
- **Changesets must pass `check-changeset`,** which decides when one is needed. `check-changeset.mjs --lint <file>` checks style; `check-changeset.mjs origin/main` checks the committed head, so run that after `git commit`.
- **Build-file lists live in one place,** `scripts/verbatim-runtime.mjs`, shared by tsdown and the size check.
- **`classify-change.mjs` maps every path,** and fails closed on paths it doesn't know.
- **Build a test's scratch git repository with `tests/git-fixture.ts`,** one `git fast-import` per file with a branch per test, not `git init` and `commit` per test. Per-test fixtures timed out on slow runners (#943).
- **In `src/`, the `escaped-regexp` lint rule flags a `new RegExp` built from interpolated values,** even constant ones. Prefer a regex literal; `lint/vitest-native-rules.mjs` lists what else it accepts.

## Traps
- **Stacked PRs get no CI and don't retarget.** Run `gh pr edit --base main`, then push an empty commit. Rerunning a job reuses the old SHA.
- **After a squash merge:** merge main, take main's side, and check that the diff equals only your own commits.
- **Nested `file:` fixtures break the frozen install on Windows.** Build them at test time.
- **The Expo consumer legs need npm 11.20.0 or later** (`MINIMUM_NPM` in `scripts/support/expo-latest.mjs`). Older npm stops with `ERESOLVE` on Expo SDK 57's react pins. A job that runs an Expo leg pins npm at or above it; `tests/expo-latest.test.ts` checks the pins.
- **A Vitest path filter that the config excludes is skipped without a word.** So each file `test:docs` lists needs a test that runs on every platform `test:docs` runs on, or the check fails (`scripts/docs-checks.mjs`).
- **Each push to `main` cancels the run before it.** Only the latest head gets a verdict, so a release waits for one run with every job finished and nothing skipped by an earlier failure.
- **A step still running at the job's `timeout-minutes` loses its whole log.** A guarded step must stop at `VN_JOB_DEADLINE_MS` after the job's start, before the job's limit (`scripts/ci/deadline.mjs`, `tests/test-native-shards.test.ts`).
- **A failed-job rerun tests the original merge commit.** After a fix lands on `main`, update the branch instead of rerunning.
- **Don't bulk-update branches.** One push starts about 32 of the account's roughly 40 concurrent jobs.
- **After any dependency change, run the full `test:native` with `VN_TEST_JOBS=1`,** not only the new test. A new devDependency can flip the engine's optional-module probe.

## Not ours (rerun once, then report)
- CDN 404s right after a publish.
- Cold-Babel 5 s timeouts, and slow Windows runners. A slow runner is slow before our code runs (restoring the bun cache takes several times longer than 15–30 s), and every test file slows, not one. The same tree's pull request run, which tests the merge ref, settles it if main has not moved since. The registry precompile warnings come from tests that drive the fallback, in every run on every OS, so they signal neither (#1008).
