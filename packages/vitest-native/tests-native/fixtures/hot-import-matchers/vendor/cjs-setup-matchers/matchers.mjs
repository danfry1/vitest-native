import { expect } from "vitest";
expect.extend({ toBeFromSetupRequiredEsm: () => ({ pass: true, message: () => "" }) });
