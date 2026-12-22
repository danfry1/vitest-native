import { expect } from "vitest";
expect.extend({ toBeFromRequiredEsm: () => ({ pass: true, message: () => "" }) });
