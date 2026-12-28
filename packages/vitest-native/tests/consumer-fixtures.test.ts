/**
 * Some legs of scripts/test-consumers.mjs run only on main or weekly, so a fixture that is
 * missing a file there passes its pull request. These check the copies without installing.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFixture, FIXTURES_ROOT, SHARED_FILES } from "../scripts/support/consumer-fixtures.mjs";

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = fs
  .readdirSync(FIXTURES_ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const RELATIVE_IMPORT = /\b(?:from|import|require\(|import\()\s*["'](\.{1,2}\/[^"']+)["']/g;
const SUFFIXES = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".json", ".ios.tsx", ".ios.ts"];

/** The relative imports in a test file or its helpers that name no file in the project. */
function missingImports(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.test\.[jt]sx?$/.test(file) && !file.includes("node_modules"))
    .flatMap((file) =>
      [...fs.readFileSync(path.join(root, file), "utf8").matchAll(RELATIVE_IMPORT)]
        .map((match) => match[1])
        .filter((specifier) => {
          const target = path.resolve(root, path.dirname(file), specifier);
          const stem = target.replace(/\.js$/, "");
          return ![target, stem, path.join(target, "index")].some((base) =>
            SUFFIXES.some((suffix) => fs.existsSync(base + suffix)),
          );
        })
        .map((specifier) => `${file}: ${specifier}`),
    );
}

describe("consumer fixtures", () => {
  let scratch: string;
  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "consumer-fixtures-"));
  });
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

  it.each(fixtures)("%s is copied with every file its tests import", (fixture) => {
    const target = path.join(scratch, fixture);
    copyFixture(fixture, target);
    expect(missingImports(target)).toEqual([]);
  });

  it("reports a shared file that was not copied", () => {
    const target = path.join(scratch, "without-shared");
    copyFixture("expo-sdk57", target);
    for (const file of Object.keys(SHARED_FILES["expo-sdk57"])) fs.rmSync(path.join(target, file));
    expect(missingImports(target)).toContainEqual(expect.stringContaining("./lib/svg-checks"));
  });

  it("are copied only through copyFixture", () => {
    const script = fs.readFileSync(path.join(PACKAGE, "scripts/test-consumers.mjs"), "utf8");
    expect(script).toContain("copyFixture(");
    expect(script).not.toMatch(/consumer-tests"|FIXTURES_ROOT/);
  });
});
