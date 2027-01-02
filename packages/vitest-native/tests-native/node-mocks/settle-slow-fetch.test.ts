/** A build that asks for the waiting package while that package still fetches the mock. */
import { expect, it, vi } from "vitest";

vi.mock("vn-settle-pair-b");

it("ends both loads", async () => {
  const { moduleRunner } = (globalThis as any).__vitest_mocker__;
  const { fetchModule } = moduleRunner;
  let fetches = 0;
  vi.spyOn(moduleRunner, "fetchModule").mockImplementation(async (...args) => {
    if (String(args[0]).includes("__mocks__") && ++fetches === 2) {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return fetchModule.apply(moduleRunner, args);
  });
  const [first, second] = await Promise.all([
    import("vn-settle-pair-a"),
    import("vn-settle-pair-a/second.js"),
  ]);
  expect([first.name, second.name]).toEqual(["real a", "real a, second file"]);
  expect(fetches).toBeGreaterThan(1);
});
