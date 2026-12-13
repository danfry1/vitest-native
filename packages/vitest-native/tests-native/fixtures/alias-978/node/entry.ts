// The same requests from the same layout: the "node" copy is loaded by Node (a require from the test).
export { file as tsOnly } from "./ts-only.js";
export { file as both } from "./both.js";
export { file as bare } from "#a978-node/target";
export { file as firstMatch } from "@a978-node/deep/target";
export { file as slash } from "~a978-node/target";
export { file as relative } from "./nested/inner";
