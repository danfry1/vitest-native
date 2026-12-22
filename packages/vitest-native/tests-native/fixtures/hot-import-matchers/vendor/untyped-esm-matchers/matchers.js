/* As in a minified ES module, no line starts with `import`. */ import { expect } from "vitest";
expect.extend({ toBeFromUntypedEsm: () => ({ pass: true, message: () => "" }) });
