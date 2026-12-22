// Marked `fails`, so timing out while awaiting act() passes it.
import { act } from "@testing-library/react-native";
import { it } from "vitest";

it.fails("is expected to time out", { timeout: 100 }, async () => {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 30_000));
  });
});
