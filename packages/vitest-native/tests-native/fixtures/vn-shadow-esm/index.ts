// An installed ES-module package that binds `Symbol` at its top level, as
// react-native-svg's `class Symbol` does. Required from a test, Node compiles it with the
// engine's import interop, which its default and namespace imports use.
import React from "react";
import * as ReactNamespace from "react";

export default class Symbol {
  static kind = "local";
}
export const seenByEval: unknown = eval("Symbol.kind");
export const imported = {
  defaultImport: typeof React.createElement,
  namespaceImport: typeof ReactNamespace.createElement,
};
