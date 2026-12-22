// One of three identical files on one worker: every way to import React Native's device
// event emitter reaches the instance React Native itself uses in this file.
import { createRequire } from "node:module";
import { DeviceEventEmitter } from "react-native";
import DeepEmitter from "react-native/Libraries/EventEmitter/RCTDeviceEventEmitter";
import { deepModule, root } from "esm-rn-lib";

const required = createRequire(import.meta.url)("react-native").DeviceEventEmitter;

test("a deep import is this file's module", () => {
  expect(DeepEmitter === required).toBe(true);
  expect(DeviceEventEmitter === required).toBe(true);
});

test("a listener added through a deep import hears React Native, and no earlier file's is left", () => {
  expect(DeepEmitter.listenerCount("ping")).toBe(0);
  const heard = vi.fn();
  DeepEmitter.addListener("ping", heard);
  required.emit("ping");
  expect(heard).toHaveBeenCalledTimes(1);
});

test("an ES module library's imports are this file's modules", () => {
  expect(root === required).toBe(true);
  const { default: value } = deepModule as { default: { default?: unknown } };
  expect((value.default ?? value) === required).toBe(true);
});
