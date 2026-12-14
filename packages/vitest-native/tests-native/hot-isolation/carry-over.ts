import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { threadId } from "node:worker_threads";
import { configure, render, screen } from "@testing-library/react-native";
import * as imported from "dispatch-cycle-lib";
import { createElement } from "react";
import { Text } from "react-native";
import { expect, it } from "vitest";
import { claimFirst } from "./resolution-memo.js";

// Shared by 21/22: state the hot runtime keeps from one file to the next, listed under
// "Known differences" in website/guide/hot-runtime.md. These pin today's behaviour, not
// the goal: the per-file isolation that fixes them (#725) turns a test red, and its line
// leaves the guide in the same change. Each file reads what an earlier one left, then
// leaves the same behind; whichever runs second asserts it saw it.
const req = createRequire(import.meta.url);
const marker = path.join(os.tmpdir(), "vn-carry-over-pair");
const seen = Symbol.for("vn.carry-over.marked");

type Fn = (() => string) & { [seen]?: true };

export async function carryOver() {
  const previous = claimFirst(marker);
  const required = req("dispatch-cycle-lib") as { fn: Fn };

  // Read before this file changes anything.
  await render(createElement(Text, { style: { display: "none" } }, "hidden"));
  const hiddenFound = screen.queryByText("hidden") !== null;
  const matcherKept = "toBeCarriedOver" in expect(0);
  const requiredKept = required.fn[seen] === true;
  const importKept = (imported.fn as Fn)[seen] === true;

  configure({ defaultIncludeHiddenElements: true });
  expect.extend({ toBeCarriedOver: () => ({ pass: true, message: () => "" }) });
  required.fn[seen] = true;
  (imported.fn as Fn)[seen] = true;

  const second = previous !== null;
  if (second) fs.rmSync(marker, { force: true });

  it("runs both files of the pair in one worker", () => {
    if (second) expect(previous).toBe(String(threadId));
  });

  it("an import and a require() of one ES package are two instances (#722)", () => {
    expect(required.fn).not.toBe(imported.fn);
    if (!second) return;
    expect(requiredKept, "the required instance is the earlier file's").toBe(true);
    expect(importKept, "the imported instance is new").toBe(false);
  });

  it("RNTL configure() in an earlier file still applies (#807)", () => {
    if (second) expect(hiddenFound).toBe(true);
  });

  it("a matcher an earlier file added with expect.extend is still there (#808)", () => {
    if (second) expect(matcherKept).toBe(true);
  });
}
