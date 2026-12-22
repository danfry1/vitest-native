import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { expect, it } from "vitest";

it("has RNTL's own matchers", async () => {
  await render(<Text>here</Text>);
  expect(screen.getByText("here")).toBeOnTheScreen();
});
