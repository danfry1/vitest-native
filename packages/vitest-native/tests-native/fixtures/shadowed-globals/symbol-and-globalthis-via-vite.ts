// A module that binds both `Symbol` and `globalThis`, as react-native-svg's `class Symbol`
// beside a module of its own `globalThis`.
import React from "react";

export default class Symbol {
  readonly kind = "local Symbol";
}
// eslint-disable-next-line no-shadow-restricted-names
var globalThis = { kind: "local globalThis" };
export const own = globalThis.kind;
export const defaultImport = typeof React.createElement;
