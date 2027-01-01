import { vi } from "vitest";
import { invariant } from "../invariant.js";
import { mockFn } from "../mock-fn.js";

const isObject = (value: unknown) => typeof value === "object" && value !== null;

export function createActionSheetIOSMock() {
  return {
    showActionSheetWithOptions: vi.fn((options: unknown, callback: unknown): void => {
      invariant(isObject(options), "Options must be a valid object");
      invariant(typeof callback === "function", "Must provide a valid callback");
    }),
    showShareActionSheetWithOptions: vi.fn(
      (options: unknown, failureCallback: unknown, successCallback: unknown): void => {
        invariant(isObject(options), "Options must be a valid object");
        invariant(typeof failureCallback === "function", "Must provide a valid failureCallback");
        invariant(typeof successCallback === "function", "Must provide a valid successCallback");
      },
    ),
    dismissActionSheet: mockFn(),
  };
}
