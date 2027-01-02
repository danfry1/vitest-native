/** A factory whose own imports are circular does not need the package waiting for it. */
import { expect, it, vi } from "vitest";

vi.mock("dispatch-target-lib", async () => {
  const { a } = await import("./settle-loop-a");
  return { source: a() };
});

it("is built before the package loads", async () => {
  expect((await import("vn-settle-consumer")).seen).toBe("ab");
});
