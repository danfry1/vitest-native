// A package imports its root-mocked CommonJS file by path after something required that
// file. Node then takes the module it holds and loads nothing, so the real load the import
// announced must not be left for the next request of the file (#917).
import { createRequire } from "node:module";

it("leaves a later request of the file its mock", async () => {
  const require = createRequire(import.meta.url);
  const file = require.resolve("vn-cjs-lib");
  expect(require("vn-cjs-lib/required").source).toBe("real");
  const own = await import("vn-cjs-lib/own-url");
  expect(own.source).toBe("real");
  jest.doMock(file, () => ({ source: "factory" }));
  expect(require(file).source).toBe("factory");
});
