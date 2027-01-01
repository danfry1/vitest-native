import { vi } from "vitest";
import { invariant } from "../invariant.js";

function validate(content: any, options: unknown, getOS: () => string) {
  invariant(
    typeof content === "object" && content !== null,
    "Content to share must be a valid object",
  );
  invariant(
    typeof content.url === "string" || typeof content.message === "string",
    "At least one of URL or message is required",
  );
  invariant(typeof options === "object" && options !== null, "Options must be a valid object");
  invariant(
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
