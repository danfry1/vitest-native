import { vi } from "vitest";

function validate(content: any, options: any, getOS: () => string) {
  const check = (valid: boolean, message: string) => {
    if (!valid) throw new Error(message);
  };
  const isObject = (value: unknown) => typeof value === "object" && value !== null;
  check(isObject(content), "Content to share must be a valid object");
  check(
    typeof content.url === "string" || typeof content.message === "string",
    "At least one of URL or message is required",
  );
  check(isObject(options), "Options must be a valid object");
  check(
    getOS() !== "android" || content.title == null || typeof content.title === "string",
    "Invalid title: title should be a string.",
  );
}

export function createShareMock(getOS: () => string) {
  return {
    share: vi.fn((content: any, options: any = {}) => {
      validate(content, options, getOS);
      return Promise.resolve({ action: "sharedAction" });
    }),
    sharedAction: "sharedAction" as const,
    dismissedAction: "dismissedAction" as const,
  };
}
