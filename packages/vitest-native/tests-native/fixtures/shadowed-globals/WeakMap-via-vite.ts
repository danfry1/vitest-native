// A module that binds `WeakMap` at its top level, loaded through Vite. Its default and
// namespace imports make the engine's output use its import interop.
import React from "react";
import * as ReactNamespace from "react";

export default function WeakMap() {}
(WeakMap as unknown as { kind: string }).kind = "local";
export const seenByEval: unknown = eval("WeakMap.kind");
export const imported = {
  defaultImport: typeof React.createElement,
  namespaceImport: typeof ReactNamespace.createElement,
};
