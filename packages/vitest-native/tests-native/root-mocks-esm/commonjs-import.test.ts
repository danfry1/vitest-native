// Root mock: __mocks__/vn-cjs-lib.js, of a CommonJS package that is imported. Node's ESM
// loader evaluates CommonJS by its path, with no parent, so the load carries no sign that
// the import was by name (#917). Also run with nodeMocks off (`--mode off`).
import { source as installed } from "vn-cjs-consumer";
import { source as nested } from "./nested/read.js";

// An older Node's ESM loader reads the module Node cached, not what a `Module._load`
// override returned, so an import that is not mocked at resolve sees neither module.
const [major, minor] = process.versions.node.split(".").map(Number);
const honorsOverride = major > 24 || (major === 24 && minor >= 18);

it.skipIf(!honorsOverride && import.meta.env.MODE.startsWith("off"))(
  "serves the root mock to an installed ES module's import by name",
  () => {
    expect(installed).toBe("mock");
  },
);

it.skipIf(!honorsOverride)("serves the root mock to a project file with its own copy", () => {
  expect(nested).toBe("mock");
});
