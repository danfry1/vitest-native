import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { threadId } from "node:worker_threads";
import { expect } from "vitest";

// Shared by 22/23: what a test file learned about installed files (file-facts.mjs,
// #935) is forgotten when the next file starts. The first file loads a compiled
// package's file, loads it again so its stat is held, then edits it (same size, a later
// mtime). The second, in the same worker, must load the edit, not the output compiled
// for the stat the first file held.
const root = path.join(fs.realpathSync(os.tmpdir()), "vn-file-facts-boundary");
const marker = path.join(os.tmpdir(), "vn-file-facts-pair");
const FILE = path.join(root, "node_modules/untranspiled-jsx-lib/index.js");

/** The worker that ran first, or null when this file is first (and has said so). */
function claimFirst(): string | null {
  try {
    fs.writeFileSync(marker, String(threadId), { flag: "wx" });
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return fs.readFileSync(marker, "utf8");
  }
}

function load() {
  delete Module._cache[FILE];
  // Named like the package this suite compiles (`transform` in its config), so the
  // engine compiles it, and loaded by a bare request, so its resolution is held.
  const req = createRequire(path.join(root, "app/index.js"));
  return (req("untranspiled-jsx-lib") as { value: string }).value;
}

export function seeChangesMadeByThePreviousFile() {
  const previous = claimFirst();
  if (previous === null) {
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(
      path.join(path.dirname(FILE), "package.json"),
      '{"name":"untranspiled-jsx-lib"}',
    );
    fs.writeFileSync(FILE, 'export const value = "a";\n');
    expect(load()).toBe("a");
    expect(load()).toBe("a");
    // Changed after this file has checked it: the next file must check again.
    const { mtime } = fs.statSync(FILE);
    fs.writeFileSync(FILE, 'export const value = "b";\n');
    const later = new Date(mtime.getTime() + 5000);
    fs.utimesSync(FILE, later, later);
    return;
  }
  fs.rmSync(marker, { force: true });
  expect(previous, "both files of the pair ran in one worker").toBe(String(threadId));
  expect(load(), "the edit is seen").toBe("b");
  fs.rmSync(root, { recursive: true, force: true });
}
