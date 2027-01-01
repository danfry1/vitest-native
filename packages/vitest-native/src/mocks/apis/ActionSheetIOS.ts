import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";

function check(valid: boolean, message: string) {
  if (!valid) throw new Error(message);
}
const isObject = (value: unknown) => typeof value === "object" && value !== null;

export function createActionSheetIOSMock() {
  return {
    showActionSheetWithOptions: vi.fn((options: unknown, callback: unknown): void => {
      check(isObject(options), "Options must be a valid object");
      check(typeof callback === "function", "Must provide a valid callback");
    }),
    showShareActionSheetWithOptions: vi.fn(
      (options: unknown, failureCallback: unknown, successCallback: unknown): void => {
        check(isObject(options), "Options must be a valid object");
        check(typeof failureCallback === "function", "Must provide a valid failureCallback");
        check(typeof successCallback === "function", "Must provide a valid successCallback");
      },
    ),
    dismissActionSheet: mockFn(),
  };
}
