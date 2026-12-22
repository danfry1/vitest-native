# Releasing vitest-native

Releases are tag-based. Pushing a `v*` tag triggers the release workflow, which **stages** the version
on npm with [OIDC trusted publishing](https://docs.npmjs.com/generating-provenance-statements) (no
tokens). A staged version is not installable until a maintainer approves it with 2FA.

## Steps

```bash
# 1. Every pull request that changes shipped code carries a changeset (CI checks this).
bun run changeset

# 2. On a release branch, version the package: bumps package.json, writes CHANGELOG.md.
bun run changeset version
#    Add the "Thank you" paragraph at the end of the version's CHANGELOG section (see below).
#    For a final release (not a candidate), rewrite website/roadmap.md for the release after it.
#    Open it as "chore(release): <version>" and merge it as AGENTS.md, "Merging", describes.

# 3. Tag the merge commit on main and push the tag.
git tag -a v<version> -m v<version> <merge-commit>
git push origin v<version>

# 4. Approve the staged version with 2FA once the workflow finishes.
npm stage approve <id>   # or approve it on npmjs.com
```

After a stable release is approved, the public docs move to it within the hour
(`.github/workflows/live-docs.yml`; run it by hand to move them now).

The release workflow refuses a tag that `main` cannot reach or that does not match the package
version. It then runs the full gate, stages the package with provenance, and creates a GitHub
Release. The release body is the version's CHANGELOG section, followed by the generated list of
merged pull requests.

## Thanking contributors

Every release thanks the people outside the maintainer whose issue was fixed (closed as completed)
or whose pull request was merged in it. Print the paragraph and paste it into the version's CHANGELOG section and its
release-notes page:

```bash
GITHUB_TOKEN=$(gh auth token) node scripts/release-thanks.mjs --release <milestone>
GITHUB_TOKEN=$(gh auth token) node scripts/release-thanks.mjs --since v<previous-version>
```

`--release` reads the GitHub milestone, so it misses an issue whose fix was milestoned but which
was not; `--since` takes everything closed after a tag or date, which covers a whole release cycle. Bots and the maintainer are left out. Read the list before
pasting it, and remove anyone who asked not to be named.

## Prereleases

To publish a release candidate, set the version to `<version>-rc.<n>` in the release PR, and keep
the notes under the `## <version>` CHANGELOG heading. A version with a prerelease part is published
to the `next` dist-tag (`npm i -D vitest-native@next`) and marked as a prerelease on GitHub.
`latest` is untouched until the final `<version>` is tagged. npm 11 refuses a prerelease without an
explicit dist-tag, so the workflow always passes one (`scripts/release-channel.mjs`).

## Provenance

Every published version includes [SLSA provenance](https://slsa.dev/), cryptographically linking the npm package to its source commit and CI build. No npm tokens are stored as secrets — authentication uses GitHub's OIDC token exchanged with the npm registry.

Releases are immutable: once published, the tag and its files cannot change. Fix a
bad release with a new patch version.
