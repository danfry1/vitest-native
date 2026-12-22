# Contributing to vitest-native

Thanks for your interest in contributing!

## Getting Started

```bash
# Clone the repo
git clone https://github.com/danfry1/vitest-native.git
cd vitest-native

# Install dependencies
bun install --frozen-lockfile

# Build
bun run build

# Run tests
bun run test
```

## Development Workflow

1. Create a branch from `main`
2. Make your changes in `packages/vitest-native/`
3. Run `bun run lint` and `bun run format` before committing
4. Add a changeset with `bun run changeset` when the change ships (see
   [Writing a changeset](#writing-a-changeset)). CI (`check-changeset`) decides: it requires
   one for anything under `packages/vitest-native/src/`, the build files, or a consumer-facing
   `package.json` field (`exports`, `engines`, `bin`, `files`, `dependencies`, peers and the
   like). Docs-only and CI-only changes need none. A production dependency bump, a Dependabot one included,
   takes a patch changeset naming the bump. An internal refactor takes `bun run changeset --empty`.
5. Open a pull request

**The docs site.** The public site describes the release npm installs by default. Vercel publishes
the `docs/live` branch, and `.github/workflows/live-docs.yml` moves that branch each hour if a new
version has been approved on npm. Nothing else commits to it. To correct the docs of the current
release without a new one, merge the fix into a branch of that release and run the workflow with that
branch as `ref`; make the same fix on `main`, or the next release undoes it.

Vercel deploys only `main` and branches named `docs/…`, and only when their changes touch the site
(`website/` and the other inputs listed in `website/scripts/skip-unless-site-changed.sh`). A pull
request that changes the site and wants a preview uses a `docs/` branch. A preview says that it
describes unreleased changes. Site changes go live with the next stable release.

## Practices

The rules every change follows, for people and agents alike, are in
[AGENTS.md](AGENTS.md): how a change is made and merged, the invariants, the traps, how to
verify a change, and the commands to use. Each area of the code adds its own in a lane file
under `agents/lanes/`. Each rule there came from a bug or a lost CI round.

The workflows that repeat are written up as skills in `.claude/skills/`, which Claude Code loads
by name and which read as checklists for anyone:

| Skill | When |
|---|---|
| `fix-a-bug` | Reproducing and fixing a bug so it cannot ship again |
| `review-a-pr` | Reviewing a PR before it merges, or re-reviewing new commits |
| `land-a-stack` | Merging a PR or a stack of PRs into main |
| `perf-measurement` | Measuring speed or resource use |
| `real-app-check` | Running a third-party app's tests against a build |
| `docs-claims` | Changing user-facing docs or site copy |
| `changeset-style` | Writing or reviewing changesets |
| `release-rc` | Cutting a release candidate or a release |

## Writing a changeset

A changeset becomes the release notes. People skim it to decide whether an upgrade affects them;
agents read it for exact names. Keep it short and write for both.

1. **A bold lead of at most ~25 words.** The effect a user sees, and who it affects (engine,
   option, versions). Someone who reads only this line should know whether it applies to them.
2. **The exact error, in backticks,** when the change fixes one, so a search for it finds the entry.
3. **One action line.** "No action needed.", or the exact option, value or command, and the way
   to opt out if there is one.
4. **At most three detail bullets,** including an honest "Not covered: …" when something is left
   out. Aim for ~80 words in total. Longer explanations belong in the docs, with a link.
5. **Write against the last stable release, never a release candidate.** A fix to something only
   a release candidate broke says so in one short clause ("a regression in an earlier 0.14
   prerelease"), or is folded into the entry for the feature it fixes.
6. **Use the user's vocabulary.** Neutral third person; never mention a person, team, report or
   conversation in the entry itself. The credit line (7) is the one place a person is named.
7. **Credit the people the change came from.** When an issue or a pull request from someone
   other than the maintainer led to the change, end the entry with one line:
   `Thanks @handle for reporting this (#12).`, `… for the fix (#12).` or
   `… for the pull request (#12).` Several people or references read `@a and @b`, `(#12, #14)`.
   Use public GitHub handles only, and never name a reporter who asked to stay anonymous.

A behaviour change or a breaking change starts its bold lead with the prefix that
`agents/lanes/delivery.md` names.

| Instead of | Say |
|---|---|
| Node-owned | loaded by Node (a `vi.mock` from a test does not reach its imports) |
| owner, ownership | whether Vite or Node loads the file |
| closure, closure walk | the packages vitest-native compiles |
| registry | React Native's precompiled modules, or just the effect ("React Native loads faster") |

For example, a 176-word entry with four bullets about compiling a workspace library's
dependencies becomes:

```md
---
"vitest-native": patch
---

**Native engine: a package that depends on a workspace library now compiles that library's React Native dependencies, such as `expo-asset`.** Tests that failed with `Cannot find module '…/expo-asset/build/Asset.fx'` now run. No action needed.

- Also applies to a library reached through a string `resolve.alias` or tsconfig `paths` without being declared.
- More installed packages are now loaded by Node, so a `vi.mock` from a test does not reach their imports.
- Not covered: regular-expression aliases and aliases other plugins add. Declare the library as a dependency instead.
```

CI checks each vitest-native changeset a pull request adds or edits
(`packages/vitest-native/scripts/check-changeset.mjs`): a bold lead of at most 30 words, at most
110 words in all (a `code span` counts as one), an action line, no `rc.N`, and none of the terms
above outside backticks. A credit line must be well formed and come last, and it does not count
toward the length or the vocabulary check. Empty changesets are exempt. Run it locally with
`node packages/vitest-native/scripts/check-changeset.mjs --lint .changeset/*.md`.

## Scripts

| Command | Description |
|---|---|
| `bun run build` | Build the package (runs tsdown under bun's runtime — see below) |
| `bun run test` | Run tests |
| `bun run test:example` | Build and test the example app |
| `bun run lint` | Lint with oxlint |
| `bun run format` | Format with oxfmt |
| `bun run format:check` | Check formatting (CI) |
| `bun run typecheck` | Type-check with tsc |
| `bun run test:consumers` | Build, pack, and run the consumer fixtures against the packed package (`VN_CONSUMERS` picks one leg) |

### The npm the consumer runs need

The consumer runs install their fixtures with npm, and need npm 11. The npm 10 that Node 22
bundles crashes on these fixtures' dependency graphs. The Expo runs
(`VN_CONSUMERS=expo-latest` and `VN_CONSUMERS=expo-next`) need npm 11.20.0 or later, the
version CI pins. With an older npm, Expo SDK 57's install stops with `ERESOLVE` on `react`,
so these runs check the version first and stop with a message naming the minimum. The check
is a floor only: it cannot tell whether a later npm rejects the same install.

### Why the build runs tsdown under bun

`build` invokes `bun --bun tsdown` rather than `tsdown`. tsdown's bin declares a Node
shebang, and from 0.22 it calls `Promise.withResolvers`, which Node did not ship until
21 — so building on Node 20 fails with `TypeError: Promise.withResolvers is not a
function`. Bun's runtime has it.

What toolchain the build itself runs under is a separate question from what Node a
consumer needs: the supported range is `engines.node` (Node 22.22.3+, 24.12+ or 26+), whose
Node 22 floor the CI matrix runs at, with RNTL 13 as the lower-bound back-compat leg.

The output is identical either way — verified by hashing `dist` from both runtimes on
tsdown 0.21 and 0.22.

## Releasing

See [RELEASING.md](RELEASING.md).

## Adding a Preset

Presets live in `packages/vitest-native/src/presets/`. Each preset exports a function that returns a `Preset` object with module factories and export lists. See existing presets for the pattern.

After adding a preset:
1. Export it from `src/presets/index.ts`
2. Add auto-detect mapping in `src/preset-map.ts`
3. Add tests in `tests/presets.test.ts`

## Adding a Mock

Component mocks go in `src/mocks/components/`, API mocks in `src/mocks/apis/`. Register new mocks in the corresponding `index.ts` barrel file and in `src/mocks/registry.ts`.
