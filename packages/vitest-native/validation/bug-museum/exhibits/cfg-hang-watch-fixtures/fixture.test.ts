// A test extended with a fixture, as in Vitest's own fixtures guide.
import { expect, test as base } from "vitest";

const test = base.extend("answer", () => 42);

test("reads a fixture", ({ answer }) => {
  expect(answer).toBe(42);
});
