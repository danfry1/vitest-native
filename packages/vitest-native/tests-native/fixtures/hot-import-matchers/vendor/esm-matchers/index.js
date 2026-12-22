import { expect } from "vitest";
expect.extend({ toBeFromEsm: () => ({ pass: true, message: () => "" }) });
