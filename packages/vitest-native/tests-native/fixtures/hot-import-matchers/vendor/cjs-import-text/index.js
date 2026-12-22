// CommonJS whose text reads like an ES module.
exports.example = `
import { expect } from "vitest";
`;
expect.extend({ toBeFromImportText: () => ({ pass: true, message: () => "" }) });
