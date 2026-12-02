import { it } from "vitest";
import { seeInstalledFilesThePreviousFileChanged } from "../hot-isolation/file-facts.js";

// The file-facts boundary pair (hot-isolation/file-facts.ts) under freshRuntime: c
// changes installed files on disk after loading them, d must see each change.
it("sees installed files the previous test file changed", () => {
  seeInstalledFilesThePreviousFileChanged();
});
