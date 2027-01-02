import { gate } from "./settle-gate";

await gate.promise;
gate.passed = true;
export const { seen } = await import("vn-settle-consumer");
