// The app does not declare this package, so Node runs it as published: an ES module.
import { DeviceEventEmitter } from "react-native";
import * as deep from "react-native/Libraries/EventEmitter/RCTDeviceEventEmitter";

export const root = DeviceEventEmitter;
export const deepModule = deep;
export * as everything from "react-native";
