// museum-ui, a TypeScript library read from source, imports museum-expo, its
// optional peer; museum-expo requires museum-modules-core, whose build/ is ES
// modules split by platform, as expo-modules-core's is.
import { expect, test } from "vitest";
import { emitterName } from "museum-ui";

test("an optional peer a workspace library loads has its dependencies compiled", () => {
  expect(emitterName).toBe("Emitter");
});
