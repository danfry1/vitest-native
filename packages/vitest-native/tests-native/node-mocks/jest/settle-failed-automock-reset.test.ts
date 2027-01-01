/** jest.resetModules() does not make a mock of what a failed automock left. */
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

declare const jest: { resetModules(): void };
const nodeRequire = createRequire(import.meta.url);

vi.mock("vn-settle-middle");
// Not an async function, so the original of vn-settle-middle fails when it requires this.
vi.mock("dispatch-redirect-lib", () => Promise.resolve({ source: "late" }));

it("still fails by name", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(import("vn-settle-middle")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
  });
  jest.resetModules();
  expect(() => nodeRequire("vn-settle-consumer/through.js")).toThrow(
    expect.objectContaining({ code: "MOCK_NOT_SEEN_BY_NODE" }),
  );
});
