import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";

export function createVibrationMock() {
  return {
    vibrate: vi.fn((pattern: unknown = 400, _repeat?: boolean): void => {
      if (typeof pattern !== "number" && !Array.isArray(pattern))
        throw new Error("Vibration pattern should be a number or array");
    }),
    cancel: mockFn(),
  };
}
