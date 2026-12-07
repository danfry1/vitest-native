// Scratch git repositories for tests of scripts that read history (#943).
//
// A fixture built with `git add` and `git commit` costs several git processes per
// commit, and a slow CI runner made a test of a dozen of them run past its timeout. This
// builds every commit of a repository with one `git fast-import`: two git processes in
// all. Tests share one repository per file, each on its own branch.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface FixtureCommit {
  /** The key of its SHA in the result. */
  name: string;
  branch: string;
  /**
   * The name of an earlier commit to build on. Without one, the commit follows the
   * branch's previous commit here, or starts a history of its own.
   */
  parent?: string;
  /** Files written (text) or deleted (null); everything else stays as in the parent. */
  files: Record<string, string | null>;
}

// Run outside any git hook's environment: GIT_DIR and the like would point at this repository.
export const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

/** A repository in a new temporary directory, with `main` checked out as HEAD. */
export function gitFixture(prefix: string, commits: FixtureCommit[]) {
  const marks = new Map(commits.map((commit, i) => [commit.name, `:${i + 1}`]));
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}`;
  const stream = commits.map((commit, i) => {
    const lines = [
      `commit refs/heads/${commit.branch}`,
      `mark :${i + 1}`,
      `committer ci <ci@example.invalid> ${1_700_000_000 + i} +0000`,
      data(commit.name),
    ];
    if (commit.parent) {
      const mark = marks.get(commit.parent);
      if (!mark) throw new Error(`git fixture: no commit named ${commit.parent}`);
      lines.push(`from ${mark}`);
    }
    for (const [file, text] of Object.entries(commit.files)) {
      // fast-import would read such a path as quoted, or as two lines.
      if (file.includes("\n") || file.startsWith('"')) {
        throw new Error(
          `git fixture: path ${JSON.stringify(file)} has a newline or a leading quote`,
        );
      }
      lines.push(text == null ? `D ${file}` : `M 100644 inline ${file}\n${data(text)}`);
    }
    return lines.join("\n");
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const exported = path.join(root, ".git", "fixture-marks");
  const git = (args: string[], input?: string) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv, input });
  try {
    git(["init", "-q", "-b", "main"]);
    git(["fast-import", "--quiet", `--export-marks=${exported}`], `${stream.join("\n")}\n`);
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
  const sha = Object.fromEntries(
    fs
      .readFileSync(exported, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(" "))
      .map(([mark, id]) => [commits[Number(mark.slice(1)) - 1].name, id]),
  );
  return { root, sha };
}
