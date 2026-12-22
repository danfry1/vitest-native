// The first attempt times out while awaiting act(); the retry passes, and so does the test.
import { act } from "@testing-library/react-native";
import { it } from "vitest";

let attempt = 0;
it("passes on its second attempt", { timeout: 100, retry: 1 }, async () => {
  if (attempt++ > 0) return;
  await act(async () => {
    await new Promise((done) => setTimeout(done, 30_000));
  });
});
