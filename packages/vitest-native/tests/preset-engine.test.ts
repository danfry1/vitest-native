/**
 * Which auto-detected presets each engine applies. The native engine runs a package's
 * own JavaScript and substitutes only its native module, so presets that replace
 * packages it can run as themselves (NATIVE_ENGINE_RUNS_PACKAGES) step aside there,
 * unless the `presets` option turns one on.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runDoctor } from "../src/cli/doctor.js";
import { activePresets } from "../src/cli/manifest.js";
import { autoDetectedPresetApplies, NATIVE_ENGINE_RUNS_PACKAGES } from "../src/preset-map.js";

describe("autoDetectedPresetApplies", () => {
  it("steps the expo, gesture-handler, flash-list and svg presets aside under the native engine only", () => {
    expect(NATIVE_ENGINE_RUNS_PACKAGES).toEqual(["expo", "gestureHandler", "flashList", "svg"]);
    for (const preset of NATIVE_ENGINE_RUNS_PACKAGES) {
      expect(autoDetectedPresetApplies(preset, "native")).toBe(false);
      expect(autoDetectedPresetApplies(preset, "mock")).toBe(true);
    }
    // These apply, with the library's own mock as their module there.
    for (const preset of ["reanimated", "worklets", "safeAreaContext"]) {
      expect(autoDetectedPresetApplies(preset, "native")).toBe(true);
    }
  });

  it("keeps the svg preset under the mock engine, where a require and an import would get two copies (#1011)", () => {
    // react-native-svg runs as itself under the native engine (#716; tests-native/svg.test.tsx).
    expect(autoDetectedPresetApplies("svg", "native")).toBe(false);
    expect(autoDetectedPresetApplies("svg", "native", { svg: true })).toBe(true);
    expect(autoDetectedPresetApplies("svg", "mock")).toBe(true);
  });

  it("applies it under the native engine when the option turns it on", () => {
    expect(autoDetectedPresetApplies("expo", "native", { expo: true })).toBe(true);
    expect(autoDetectedPresetApplies("expo", "native", { expo: false })).toBe(false);
    expect(autoDetectedPresetApplies("expo", "native", { navigation: false })).toBe(false);
  });
});

describe("the CLI's view of the active presets", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  });

  it("matches the engine's rule", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vn-preset-engine-"));
    roots.push(root);
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    const pkg = path.join(root, "node_modules", "expo-constants");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version: "58.0.0" }));
    expect(activePresets(root, [], "native")).not.toContain("expo");
    expect(activePresets(root, [], "mock")).toContain("expo");
  });

  it("leaves svg out under the native engine only", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vn-preset-engine-"));
    roots.push(root);
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    const pkg = path.join(root, "node_modules", "react-native-svg");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version: "15.16.0" }));
    expect(activePresets(root, [], "native")).not.toContain("svg");
    expect(activePresets(root, [], "mock")).toContain("svg");
    // No react-native here, so doctor's engine is the mock engine, which applies it.
    expect(runDoctor(root).lines.join("\n")).toContain("react-native-svg → svg");
  });
});
