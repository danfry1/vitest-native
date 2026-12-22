// One of two files that each mock React Native: a compiled .mjs library gets its own file's.
import { linking } from "mjs-rn-lib";

jest.mock("react-native", () => ({
  __esModule: true,
  DeviceEventEmitter: {},
  Linking: "second",
}));

test("the library gets this file's mock", () => {
  expect(linking()).toBe("second");
});
