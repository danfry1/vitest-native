// Compiled like mjs-rn-lib, and asks for React Native with import() too.
import { DeviceEventEmitter } from "react-native";

export const root = DeviceEventEmitter;
export const load = () => import("react-native");
