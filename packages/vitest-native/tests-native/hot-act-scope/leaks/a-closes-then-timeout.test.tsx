// Passes with an act() its body does not wait for, which closes during the next file's wait.
import { act } from "@testing-library/react-native";
import { it } from "vitest";

it("leaves an act that closes later", () => {
  void (async () => {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 400));
    });
  })();
});
