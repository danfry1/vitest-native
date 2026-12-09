// A module that binds `globalThis` itself at its top level. Its default and namespace
// imports make the engine's compiled output use its import interop.
import React from "react";
import * as ReactNamespace from "react";

// eslint-disable-next-line no-shadow-restricted-names
var globalThis = { kind: "local globalThis" };
export const own = globalThis.kind;
export const imported = {
  defaultImport: typeof React.createElement,
  namespaceImport: typeof ReactNamespace.createElement,
};
