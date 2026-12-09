// A module whose own top-level names are globals' names, as react-native-svg's
// `class Symbol` (src/elements/Symbol.tsx) is. Its default and namespace imports make
// the engine's compiled output use its import interop.
import React from "react";
import * as ReactNamespace from "react";

export default class Symbol {
  readonly kind = "local Symbol";
}
export class WeakMap {}
export class Object {}
export class Map {}
export const imported = {
  defaultImport: typeof React.createElement,
  namespaceImport: typeof ReactNamespace.createElement,
};
