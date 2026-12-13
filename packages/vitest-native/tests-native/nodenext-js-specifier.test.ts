/**
 * #978: a file Node loads imports `./emitter.js` where only emitter.ts exists, in a
 * project with no alias that maps the extension away. Jest (29 and 30, jest-expo) and
 * Metro fail on it too; here the failure names the cause and the moduleNameMapper /
 * resolve.alias remedy (node-aliases.test.ts runs the remedy).
 */
import { createRequire } from "node:module";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);

function thrownBy(load: () => unknown): { code?: unknown; message: string } {
  try {
    load();
  } catch (error) {
    return error as { code?: unknown; message: string };
  }
  throw new Error("expected the load to throw");
}

it("names a NodeNext ./x.js import of TypeScript source, and the remedy", () => {
  const error = thrownBy(() => require("./fixtures/nodenext-978/entry.ts"));
  expect(error.code).toBe("JS_SPECIFIER_FOR_TS_SOURCE");
  expect(error.message).toContain("'./emitter.js'");
  expect(error.message).toContain("names emitter.ts");
  expect(error.message).toContain("Jest and Metro do not resolve it either");
  expect(error.message).toContain("replacement: '$1'");
});

it("leaves a missing file with no TypeScript source Node's own error", () => {
  const error = thrownBy(() => require("./fixtures/nodenext-978/missing.ts"));
  expect(error.code).toBe("MODULE_NOT_FOUND");
});
