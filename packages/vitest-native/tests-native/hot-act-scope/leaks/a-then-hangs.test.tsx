// Times out before its act() starts: the scope opens after the test was reported as failed.
import { act } from "@testing-library/react-native";
import { it } from "vitest";

it("times out, then hangs inside act", { timeout: 100 }, async () => {
  await new Promise((done) => setTimeout(done, 200));
  await act(async () => {
    await new Promise((done) => setTimeout(done, 30_000));
  });
});

it("gives it time to get there", async () => {
  await new Promise((done) => setTimeout(done, 300));
});
