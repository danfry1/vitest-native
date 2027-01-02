/**
 * An installed package can name a mocked one by an npm alias, which its own manifest declares
 * or only the project's does (vn-peer-alias, linked to vn-cjs-lib), or by a subpath import.
 * None is the name the mocked file's path holds.
 */
import { expect, it, vi } from "vitest";

vi.mock("dispatch-target-lib", () => ({ source: "mock" }));
vi.mock("vn-peer-alias", () => ({ source: "mock" }));
vi.mock("vn-dual-lib/cid", () => ({ source: "mock" }));

it.each(["alias.cjs", "alias.mjs", "hash.cjs", "hash.mjs", "peer.cjs", "peer.mjs"])(
  "serves the mock to %s",
  async (file) => {
    expect((await import(`vn-alias-reader/${file}`)).source).toBe("mock");
  },
);

it("fails by name for an alias of a package whose builds differ", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(import("vn-alias-reader/dual.cjs")).rejects.toMatchObject({
    code: "MOCK_NOT_SEEN_BY_NODE",
    message: expect.stringContaining("the mock cannot be matched"),
  });
});
