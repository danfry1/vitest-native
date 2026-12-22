// A beforeAll hook times out while awaiting act(): no test runs, so none fails.
import { act } from "@testing-library/react-native";
import { beforeAll, it } from "vitest";

beforeAll(async () => {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 30_000));
  });
}, 100);

it("never runs", () => {});
