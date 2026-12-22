// A module that binds `globalThis` at its top level, loaded through Node. Its default and
// namespace imports make the engine's output use its import interop.
import React from "react";
import * as ReactNamespace from "react";

export default function globalThis() {}
(globalThis as unknown as { kind: string }).kind = "local";
export const seenByEval: unknown = eval("globalThis.kind");
export const imported = {
  defaultImport: typeof React.createElement,
  namespaceImport: typeof ReactNamespace.createElement,
};
