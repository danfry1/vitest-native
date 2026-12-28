// A package's own load of its root-mocked file by absolute path or `file:` URL. Jest
// matches a root mock by request name, so such a load is the real module (#917).
import { createRequire } from "node:module";
import { source as byUrl } from "vn-dual-lib/own-url";
import { source as commonJsByUrl } from "vn-cjs-lib/own-url";
import { CID } from "vn-dual-consumer";

it("keeps a require by absolute path real", () => {
  const own = createRequire(import.meta.url)("vn-dual-lib/own-path");
  expect(own).toEqual({ joined: "real-cjs", resolved: "real-cjs" });
});

it("keeps an import of a file: URL real, beside the mock an import by name gets", () => {
  expect(byUrl).toBe("real-esm");
  expect(commonJsByUrl).toBe("real");
  expect(CID.parse("bafy").source).toBe("mock");
});
