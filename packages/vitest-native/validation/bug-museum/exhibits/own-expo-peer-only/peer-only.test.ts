// A library tested in its own repository lists expo only as a peer (pnpm installs it).
// Expo's runtime installs globals (vendor/expo: `URL`, as SDK 58 does).
import { expect, test } from "vitest";

const g = globalThis as { __museumExpoURL?: unknown; __museumExpoRuntimeRuns?: number };
const urlAtSetup = g.__museumExpoURL;

test("a library's peer-only expo is the engine's, so Expo's runtime is installed once, at setup", async () => {
  expect(typeof urlAtSetup, "Expo's runtime was installed at setup").toBe("function");
  const { inExpoGo } = await import("./src/index");
  expect(inExpoGo()).toBe(false);
  expect(g.__museumExpoRuntimeRuns, "Expo's runtime ran once").toBe(1);
  expect(g.__museumExpoURL, "importing the library left Expo's globals as they were").toBe(
    urlAtSetup,
  );
});
