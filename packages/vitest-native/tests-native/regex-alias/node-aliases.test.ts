/**
 * #978: a request Node answers for a project file takes the project's aliases as the
 * same request does through Vite: before resolution, the first matching entry in Vite's
 * order, relative and RegExp entries included. The oracle is Vite itself: the `node`
 * and `vite` fixture copies make the same requests from the same layout, and each
 * target names its own file. Aliases are in vitest.regex-alias.config.mts.
 */
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import * as viaVite from "../fixtures/alias-978/vite/entry";
import { read } from "@partial-mock/api";

declare const jest: { requireActual<T = any>(path: string): T };

const require = createRequire(import.meta.url);

it("resolves each request to the file Vite resolves it to", () => {
  // Not vacuous: Vite's own answers, as Vite 8 gives them for these aliases.
  expect({ ...viaVite }).toEqual({
    tsOnly: "ts-only.ts",
    both: "both.js",
    bare: "regex-target/target.ts",
    firstMatch: "str-short/deep/target.ts",
  });
  const viaNode = require("../fixtures/alias-978/node/entry.ts") as typeof viaVite;
  expect({ ...viaNode }).toEqual({ ...viaVite });
});

it("leaves the owner to the resolved file: an aliased request is the file's one instance", () => {
  expect(require("../fixtures/alias-978/node/ts-only.js")).toBe(
    require("../fixtures/alias-978/node/ts-only.ts"),
  );
});

it("applies a RegExp alias to a requireActual Node answers", () => {
  expect(jest.requireActual<{ read: unknown }>("@partial-mock/api").read).toBe(read);
});
