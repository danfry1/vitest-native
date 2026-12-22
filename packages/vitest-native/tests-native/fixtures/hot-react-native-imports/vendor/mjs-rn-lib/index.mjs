// The app lists this package in `transform`, so the engine compiles it.
import { DeviceEventEmitter, Linking } from "react-native";
import * as deep from "react-native/Libraries/EventEmitter/RCTDeviceEventEmitter";

export const root = DeviceEventEmitter;
export const deepModule = deep;
export const linking = () => Linking;
