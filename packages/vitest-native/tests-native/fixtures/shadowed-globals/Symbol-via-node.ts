// A module that binds `Symbol` at its top level, loaded through Node. Its default and
// namespace imports make the engine's output use its import interop.
import React from "react";
import * as ReactNamespace from "react";

export default function Symbol() {}
(Symbol as unknown as { kind: string }).kind = "local";
export const seenByEval: unknown = eval("Symbol.kind");
export const imported = {
  defaultImport: typeof React.createElement,
  namespaceImport: typeof ReactNamespace.createElement,
};
