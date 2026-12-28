// Root mock: __mocks__/vn-aliased-lib/cid.js. vn-aliased-lib is a link to a package named
// vn-orig-lib, as pnpm installs `"vn-aliased-lib": "npm:vn-orig-lib@1"`, and
// vn-alias-consumer has a copy of its own. Jest matches a root mock by request name, so
// the alias is mocked in both copies and the package's own name in neither (#917).
import fs from "node:fs";
import { createRequire } from "node:module";
import { source } from "vn-alias-consumer";
import { source as original } from "vn-alias-consumer/original";

const require = createRequire(import.meta.url);

it("serves the root mock to an import of the alias in another copy", () => {
  expect(source).toBe("mock");
  // Which build of a dual package an import loads depends on ownershipModel.
  expect(original).toMatch(/^real-(esm|cjs)$/);
});

it("serves the root mock to a require of the alias in either copy", () => {
  expect(fs.realpathSync(require.resolve("vn-aliased-lib/cid"))).toContain("vn-orig-lib");
  expect(require("vn-aliased-lib/cid").source).toBe("mock");
  expect(require("vn-alias-consumer/require")).toMatchObject({
    source: "mock",
    original: "real-cjs",
  });
});
