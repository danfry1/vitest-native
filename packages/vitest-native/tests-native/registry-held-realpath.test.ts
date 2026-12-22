/**
 * The worker installs React Native's precompiled registry, and the library registry beside
 * it, before any test runs. Each realpaths its registry file (under node_modules/.cache) to
 * match the parent Node records for the registry's own requires. Those real paths are the
 * worker's held answers (installed-realpath.mjs, #1014), the ones every other caller in the
 * worker gets, so they sit in the worker's held map.
 */
import { expect, it } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import { nodeDispatch } from "../src/node-dispatch.mjs";

it("realpaths the installed registry files through the worker's held answers", () => {
  const held = (nodeDispatch().channel("installed-realpath") as { node: Map<string, string> }).node;
  const registryFiles = [...held.keys()].filter((file) =>
    /[\\/]\.cache[\\/]vitest-native[\\/]registry[\\/](rn|lib)-[^\\/]+\.cjs$/.test(file),
  );
  const kinds = registryFiles.map((file) => /[\\/](rn|lib)-[^\\/]+$/.exec(file)![1]).toSorted();
  // React Native's registry and the library registry, each held once: given and real
  // spellings are one key when the cache directory is not behind a link.
  expect(new Set(kinds)).toEqual(new Set(["lib", "rn"]));
});
