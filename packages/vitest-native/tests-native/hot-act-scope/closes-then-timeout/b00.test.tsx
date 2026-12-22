// Times out while awaiting act(), after the earlier file's scope closed: this file is the one to name.
import { act } from "@testing-library/react-native";
import { it, vi } from "vitest";

it("hangs inside act", { timeout: 100 }, async () => {
  vi.useRealTimers();
  await act(async () => {
    await new Promise((done) => setTimeout(done, 30_000));
  });
});
