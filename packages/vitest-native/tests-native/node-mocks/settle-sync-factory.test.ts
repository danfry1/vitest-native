/**
 * A synchronous factory runs when a require needs it, not when a package that could reach
 * it loads: a test sets what the factory reads first.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { other } from "vn-settle-pair-a";

const held = vi.hoisted(() => ({ name: "initial", runs: 0 }));
// vi.mock("vn-settle-pair-b", async () => ({ name: "commented out" }));
vi.mock("vn-settle-pair-b", () => {
  held.runs++;
  return { name: held.name };
});

beforeEach(() => {
  held.name = "set by the test";
});

it("reads what the test set", () => {
  expect(held.runs).toBe(0);
  expect(other()).toBe("set by the test");
  expect(held.runs).toBe(1);
});
