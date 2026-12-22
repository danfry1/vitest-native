import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { threadId } from "node:worker_threads";
import { configure, render, screen } from "@testing-library/react-native";
import * as imported from "dispatch-cycle-lib";
import { createElement } from "react";
import { Text } from "react-native";
import { afterAll, expect, it } from "vitest";

// Shared by 21/22 here (hot) and the carry-over pair in hot-fresh-runtime (freshRuntime):
// state that crosses, or once crossed, from one file to the next. The package instances
// still do and are listed under "Known differences" in website/guide/hot-runtime.md: that
// test pins today's behaviour, not the goal, so the isolation that fixes it (#725) turns it
// red, and its line leaves the guide in the same change. Each file reads what an earlier
// one left, then leaves the same behind; whichever runs second checks what it saw.
const req = createRequire(import.meta.url);
const seen = Symbol.for("vn.carry-over.marked");

// Which of the pair runs first varies; see resolution-memo.ts for the marker protocol.
const marker = path.join(os.tmpdir(), "vn-carry-over-pair");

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

type Fn = (() => string) & { [seen]?: true };

export async function carryOver() {
  const previous = claimFirst();
  const required = req("dispatch-cycle-lib") as { fn: Fn };
  const importedFn = imported.fn as Fn;

  // Read before this file changes anything.
  await render(createElement(Text, { style: { display: "none" } }, "hidden"));
  const hiddenFound = screen.queryByText("hidden") !== null;
  const matcherKept = "toBeCarriedOver" in expect(0);
  const requiredKept = required.fn[seen] === true;
  const importKept = importedFn[seen] === true;

  configure({ defaultIncludeHiddenElements: true });
  // The setting takes effect in this file, so not finding the element in the next one
  // means the setting did not carry, not that the element cannot be found.
  const hiddenFoundAfterConfigure = screen.queryByText("hidden") !== null;
  expect.extend({ toBeCarriedOver: () => ({ pass: true, message: () => "" }) });
  required.fn[seen] = true;
  importedFn[seen] = true;

  const second = previous !== null;
  if (second) {
    fs.rmSync(marker, { force: true });
    // For later files on the worker.
    afterAll(() => {
      delete required.fn[seen];
      delete importedFn[seen];
    });
  }

  // Exactly one file of the pair takes each path. A file that took the first path finds
  // nothing left behind, so if both did, the later one fails here: it sees the earlier
  // file's required mark, which both modes keep.
  it("runs as one file of a pair in one worker", () => {
    if (second) expect(previous).toBe(String(threadId));
    else
      expect({ hiddenFound, matcherKept, requiredKept, importKept }).toEqual({
        hiddenFound: false,
        matcherKept: false,
        requiredKept: false,
        importKept: false,
      });
  });

  it("finds the hidden element once this file calls configure()", () => {
    expect(hiddenFoundAfterConfigure).toBe(true);
  });

  it("an import and a require() of one ES package are two instances (#722)", () => {
    expect(required.fn).not.toBe(importedFn);
    if (!second) return;
    expect(requiredKept, "the required instance is the earlier file's").toBe(true);
    expect(importKept, "the imported instance is new").toBe(false);
  });

  it("RNTL configure() in an earlier file does not apply (#807)", () => {
    expect(hiddenFound).toBe(false);
  });

  it("a matcher an earlier file added with expect.extend is gone (#808)", () => {
    expect(matcherKept).toBe(false);
  });
}
