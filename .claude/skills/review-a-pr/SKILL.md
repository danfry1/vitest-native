---
name: review-a-pr
description: Review a pull request independently before it merges, and give a verdict pinned to its head commit. Use when asked to review a PR, or to re-review one after new commits.
---

# Review a pull request

1. **Review only what you did not write.** Read it adversarially: look for reasons not to
   merge. The brief is the issue, AGENTS.md, the lane file and the risky questions, not the
   author's conclusion.
2. **Pin the head.** Note `gh pr view <n> --json headRefOid` before reading. The verdict is
   for that commit only.
3. **Scope against the issue.** Every changed file serves the issue; anything else is a
   finding.
4. **For each acceptance criterion, name the test that proves it** and the evidence that it
   fails without the fix (a mutation run, or a red run before the fix). A test that stays
   green without the fix proves nothing.
5. **Check claims against the source.** Comments, docs, the changeset and the PR text say
   what the code does, and no more.
6. **Check the project's standards** (AGENTS.md, "Rules for every lane"):
   - no new patch sites or swallowed catches (`scorecard.json` may only go down);
   - nothing that passed on the last release now fails without a named error and a remedy;
   - public wording is honest, neutral and in the user's vocabulary, and names no private
     source;
   - closing keywords aim only at what the PR resolves;
   - a changeset is present when `check-changeset` requires one (see `changeset-style`).
7. **Give the verdict as `PASS at <sha>` or `FAIL at <sha>`,** then the findings, ranked:
   - **blocker:** `file:line` and a concrete failure scenario (this input, this wrong result);
   - **should-fix:** worth fixing before merge;
   - **nit:** style and wording.
8. **Re-review every later commit as a delta** from the reviewed SHA, with a new verdict at
   the new head.
9. **Merge only the reviewed head,** once the required checks are green and every thread is
   resolved: `gh pr merge <n> --squash --match-head-commit <sha>` (see `land-a-stack`).
