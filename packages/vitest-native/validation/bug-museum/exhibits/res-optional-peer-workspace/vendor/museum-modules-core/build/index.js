// expo-asset's Asset.fx shape: ES module syntax in a CommonJS-typed package, an
// extensionless import that a platform file answers on native, and a named import that
// only the web file provides, guarded by the default export's property.
import EventEmitter, { Emitter as WebEmitter } from "./EventEmitter";

export const Emitter = EventEmitter.Emitter || WebEmitter;
