// An afterAll hook times out while awaiting act(), after its test passed.
import { act } from "@testing-library/react-native";
import { afterAll, it } from "vitest";

afterAll(async () => {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 30_000));
  });
}, 100);

it("passes", () => {});
