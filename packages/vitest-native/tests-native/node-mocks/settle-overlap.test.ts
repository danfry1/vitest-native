/** Packages loaded while a mock they read is still being built wait for it too. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-middle");
vi.mock("dispatch-redirect-lib", async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { source: ["slow"] };
});

it("gives each the automock, not the real module behind it", async () => {
  const first = import("vn-settle-consumer/through.js");
  await new Promise((resolve) => setTimeout(resolve, 30));
  const second = import("vn-settle-consumer/through-too.js");
  const middle = await import("vn-settle-middle");
  // Automocking empties an array; the real module has the one element.
  expect(middle.seen).toEqual([]);
  expect((await first).seen).toBe(middle.seen);
  expect((await second).seen).toBe(middle.seen);
});
