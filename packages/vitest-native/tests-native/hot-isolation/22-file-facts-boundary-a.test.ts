import { it } from "vitest";
import { seeInstalledFilesThePreviousFileChanged } from "./file-facts.js";

// Order-independent twin of the other file-facts-boundary file: whichever runs first
// changes installed files on disk, and the second must see each change.
it("sees installed files the previous test file changed", () => {
  seeInstalledFilesThePreviousFileChanged();
});
