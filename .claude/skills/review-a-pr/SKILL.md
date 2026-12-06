---
name: review-a-pr
description: Review a pull request independently before it merges, and give a verdict pinned to its head commit. Use when asked to review a PR, or to re-review one after new commits.
---

# Review a pull request

1. **Review only what you did not write.** Read it adversarially: look for reasons not to
   merge. Start from the issue, AGENTS.md, the lane file and the questions the requester
   asks, if any, not from the author's conclusion.
2. **Pin the head.** Note `gh pr view <n> --json headRefOid` before reading. The verdict is
   for that commit only.
3. **Scope against the issue.** Every changed file serves the issue; anything else is a
   finding.
4. **For each acceptance criterion, name the test that proves it** and the evidence that it
   fails without the fix (a mutation run, or a red run before the fix). A test that stays
   green without the fix proves nothing.
5. **Check claims against the source.** Comments, docs, the changeset and the PR text say
   what the code does, and no more.
6. **Check the project's standards** in AGENTS.md, "Rules for every lane": the scorecard
   invariant (no new patch sites or swallowed catches), honest and neutral public wording
   that names no private source, closing keywords, and the changeset `check-changeset`
   requires (see `changeset-style`).
7. **Give the verdict as `PASS at <sha>` or `FAIL at <sha>`,** then the findings, ranked:
   - **blocker:** `file:line` and a concrete failure scenario (this input, this wrong result);
   - **should-fix:** worth fixing before merge;
   - **nit:** style and wording.
8. **Re-review every later commit as a delta** from the reviewed SHA, with a new verdict at
   the new head.
9. **Leave the merge to whoever merges.** Only a head with a `PASS at <sha>` verdict can
   merge, under AGENTS.md, "Merging".
