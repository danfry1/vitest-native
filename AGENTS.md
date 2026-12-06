# vitest-native: guide for agents and contributors

Read this before changing anything, whether you are a person or a coding agent.
Then read the file for the lane your change is in. It is written for any tool.
Tool-specific setup lives in thin adapter files; `CLAUDE.md` only imports this
file.

Decisions cited as "ADR NNNN" are recorded in `docs/adr/`. Each rule has one
home: this file for rules every lane follows, a lane file for its own lane, and
a skill in `/.claude/skills/` for a step-by-step procedure. Elsewhere a rule is
linked, not restated.

## How a change is made

- **An issue is the spec, and a pull request is the deliverable.** Nothing
  reaches `main` except as a squash-merged pull request (see
  [Merging](#merging)).
- **One issue, one branch, one pull request.** Name the branch
  `<issue>-<slug>`. If you were given an issue to work on, stay inside it.
  Before changing files outside your lane, adding a dependency, or editing a
  hotspot file (below), ask. Improvements you notice along the way become a
  suggestion for a new issue, not part of your diff.
- **Before a pull request is ready:**
  - tests are written first and mutation-checked;
  - `bun run test`, `bun run typecheck`, `bun run lint` and
    `bun run format:check` pass;
  - it has a changeset if `scripts/check-changeset.mjs` requires one
    (`/CONTRIBUTING.md`, "Development Workflow", says when);
  - once ready, it goes to an independent reviewer, who follows the
    `review-a-pr` skill (see [Merging](#merging)).
- **When you learn something that will stay true,** add it to your lane's
  file in the same pull request.

### Merging

A pull request is merged, by the maintainer or by a lead agent, when all of
these hold at the head commit being merged:

- **An independent review has passed.** The reviewer, a person or an agent,
  did not write the change and reads it adversarially: scope against the
  issue, and the test that proves each acceptance criterion. Commits pushed
  after the review are reviewed again.
- **The required checks are green.**
- **Every review thread is resolved.**
- **It is next in the merge order.** Pull requests merge one at a time.

It is squash-merged, pinned to the reviewed head
(`gh pr merge <n> --squash --match-head-commit <sha>`), so nothing pushed
after the review can land with it.

**Only the maintainer** pushes release tags, approves the staged npm version
with 2FA, approves new dependencies and installs, and sets the project's
direction.

### Working alone

Everything above applies to a single person or a single agent. Pick an issue,
branch, write the tests first, run the checks, and open a pull request.

### Working as one of several agents

When several agents work at once:

- each works in its own git worktree, on one issue;
- at most one agent works in each lane, and at most three or four work in total;
- changes to the lockfile, root config or CI run on their own.

Report to whoever assigned the work, through the channel they gave you. Keep
each report to one line, and send one only at these points:

```
[<lane>-<issue>] PR #<n> opened · closes #<issue> · check <green|red>
[<lane>-<issue>] QUESTION: <what is unclear> · recommend: <your answer>
[<lane>-<issue>] BLOCKED: <what is stopping you>
[<lane>-<issue>] FOLLOW-UP: <a suggested new issue>
```

## Lanes

`agents/lanes.json` says which lane owns every tracked file.
`tests/agent-lanes.test.ts` fails if any file has no owner. Where globs
overlap, the first matching lane owns the file.

| Lane | Owns |
| --- | --- |
| [compat](agents/lanes/compat.md) | Jest compatibility, presets, mocks, matchers, and the library-support files in `src/native/` |
| [cli](agents/lanes/cli.md) | `src/cli/` |
| [runtime](agents/lanes/runtime.md) | The rest of `src/native/`, the top-level `src/` modules, and `tests-native/` |
| [evidence](agents/lanes/evidence.md) | `validation/`, `crosscheck/`, `consumer-tests/`, `ecosystem-probe/`, the ratchet files, `/bench/` and `/apps/` |
| [docs](agents/lanes/docs.md) | `/website/` outside the guide pages, `docs/`, the READMEs and the agent guide |
| [delivery](agents/lanes/delivery.md) | CI, scripts, lint rules, manifests, the lockfile and root config |

Paths are relative to `packages/vitest-native/` unless they start with `/`.

**Shared, with no lane:** `tests/`, changesets and `/website/guide/`. A change
adds its own tests, its own changeset, and its own guide page.

**Hotspot files.** Many changes need these, so each has one owner:

- `package.json` and `/bun.lock` belong to **delivery**. Other lanes ask.
- `src/plugin.ts` and `src/types.ts` belong to **runtime**. A new option from
  another lane waits until runtime work in progress has merged.
- `tests/native-unit.test.ts` is shared and large. Add new tests in a separate
  file per module, not to this file.

## Rules for every lane

### Invariants

- **Fail loudly, by name. Never fall back silently.** A file that passes under
  Jest may fail here only through a named limit with a remedy. Error codes live
  in `src/errors.mjs`. (ADR 0008, 0017)
- **One owner per module instance.** The same file evaluated by Vite and by
  Node is two instances. (ADR 0004)
- **A behaviour change ships in one of two ways.** A change still on trial,
  whose default is not yet decided, goes behind the flag table in
  `src/flags.ts` (`{name, adr, since, decideBy}`) as an opt-in
  `experimental.*` option. At most 2 flags are live, and a flag past its
  `decideBy` date blocks release (ADR 0016-a). A decided change to a default
  or behaviour ships in a minor release, with a "Behaviour change:"
  changeset that names the upgrade step, and the way to keep the old
  behaviour where there is one (`agents/lanes/delivery.md`). Refactors ship
  without either.
- **No structural scorecard metric may rise:** patch sites, environment
  switches, private globals and swallowed catches. (ADR 0002;
  `scorecard.json`)
- **Every new public option has an ADR,** and a section in
  `/website/guide/plugin-options.md`. (ADR 0016)

### Settled decisions (ADR 0017; don't reopen them)

- No parallel v2 runtime.
- No Jest-exact "strict" isolation tier beside stock and hot.
- No realm or vm-pool isolation.
- No single Vite graph for React Native.
- No Oxc for React Native, Flow or codegen specs.
- No fetching at run time.
- No Hermes, Fabric or Fantom.
- No react-native-web.
- No codemod that edits user tests.
- No patching of dependencies, or of React or scheduler internals.
- No more than two runtime dependencies.

### Conventions

- **Every addition needs a reason you can name today.** A new file, script,
  option, abstraction or dependency must serve the issue in hand, not a
  possible future. Prefer deep modules with small, typed contracts over many
  thin ones. Logic used in one place lives in that place; a script earns a
  file of its own only when CI or a documented command runs it.
- **Don't reassign members of objects you don't own** (`vi`, `expect`, React
  Native exports). Add to our own `jest` object, and read state from its
  owner rather than mirroring it in a flag. The no-monkey-patching lint rule
  enforces this. Where an override cannot be avoided, install it once per
  object and test it in a reused worker and through `vi.resetAllMocks()`.
- **Use closing keywords (`fixes`, `closes`, `resolves` and their forms) only
  for what the pull request itself resolves.** A squash merge copies the pull
  request's text into the commit, and GitHub acts on every keyword when it
  reaches `main`. For anything else, write "fixed by #N" or "see #N". CI fails
  a pull request that aims a closing keyword at another pull request.
- **In a `"type": "module"` package, CommonJS goes in `.cjs` files.**
- **Guard every `rm -rf` in a script:** `rm -rf "${dir:?}"`, and refuse a
  target outside the scratch directory.
- **Recorders refuse impossible results,** such as an all-fail baseline or a
  tiny RSS, so bad measurements never become data.
- **Pull request text and changesets are neutral and in the user's
  vocabulary.** Credit outside reporters and contributors with a final
  `Thanks @handle for … (#N).` line.
- **Install nothing new without the maintainer's approval.** Pin an exact
  version that was released at least 7 days ago.
- **Never force-push or rebase a pushed branch.** Merge `origin/main` instead.

### Traps

- **After every merge, audit the result blob by blob, and resolve data files
  from main.** A file that matches the branch's pre-merge version but differs
  from main's is a silent revert. The procedure and the script are in the
  `land-a-stack` skill, steps 4 and 6.
- **When `package.json` conflicts,** merge both sides' additions, then check
  that every script it names still exists.
- **Never use `git stash`.** Every worktree of a repository shares one stash,
  so `git stash pop` can apply another worktree's changes. Commit work in
  progress to your own branch, or make a scratch copy with
  `git worktree add`. For a mutation check, write the old text with
  `git show origin/main:<path> > <path>`, and restore from a copy.
- **Pass shell flags as literals or arrays.** zsh doesn't word-split an
  unquoted variable.
- **Run one heavy suite at a time, and wait on a process or a PID, never on
  command-line text,** which can match your own shell. Check with
  `pgrep -fl 'node .*vitest(\.mjs)? run'`.
- **Never undo a step in a prepared environment with `git checkout` or
  `git reset`.** Throw the copy away instead, and diff `package.json` and the
  lockfile around every install.
- **`vitest run -u <path>` updates everything.** Vitest reads the path as
  the update type, runs every file and rewrites every snapshot. Write
  `vitest run <path> -u`.
- **`vitest run` with an empty file list runs the whole suite.** A script
  that builds the list must stop when it is empty.
- **Long and timed runs need a machine that won't sleep** (`caffeinate -i` on
  macOS). A sleeping laptop stalls a run and looks like a hang: check
  `pmset -g log` before believing any timeout.

### Verification

- **Mutation-check every new regression test:** turn the fix off, watch the
  test fail, then restore it. A scripted mutation must match the text as the
  formatter left it, because oxfmt rewraps long lines.
- **Read the `Test Files` line, not only `Tests`.** It must be non-empty and
  show no skipped files.
- **Loops and classifiers count what they actually checked,** and assert a
  minimum.
- **Run gates as the package's scripts, from inside `packages/vitest-native`,
  with `set -o pipefail`.** Run from the repository root, a formatter can
  match no files and pass. Never pipe a gate into `tail`, and make a commit
  depend on the gate's own exit code.
- **Check any new probe or measurement against a known value once** before
  trusting it.
- **Speed claims need repeated runs, medians and the raw output kept.** Count
  resolutions, evaluations and loads first; wall-clock time is only a
  tripwire.

## Commands

Run these from the repository root unless noted.

- `bun install --frozen-lockfile` first in a new worktree, and again after
  merging `main` into a long-lived branch.
- `bun run test`, `bun run typecheck`, `bun run lint`, `bun run format:check`.
- `bun run test:native` before pushing a change to a served mock or the native
  engine.
- `bun run build` after merges, because the native configs import `dist/`.
- **Never use `bunx` or `npx`.** Run a tool with `bun run <script>` or
  `./node_modules/.bin/<tool>`. Where a tool is missing from `node_modules`,
  both fetch its latest release and run it, unpinned; a tool that is not in
  the lockfile is a new dependency. `tests/no-bunx-npx.test.ts` (scripts and
  workflows) and `tests/practices.test.ts` (the docs) enforce this.
- Install a throwaway fixture outside the repository (a reproduction, an older
  library) with `node packages/vitest-native/scripts/scratch-install.mjs <dir>`, never a plain
  `bun install`. A directory outside the repository doesn't read
  `bunfig.toml`, so it gets neither the release-age floor nor the
  resolutions; the script applies both and installs with scripts off.
- After moving fixtures around, check `bun.lock` for temporary `file:` paths
  before committing.
- Don't commit `.vitest/`, `.tmp/`, `coverage/` or reporter output (the file
  `--reporter=json` writes). Check `git status` after a debugging run.
