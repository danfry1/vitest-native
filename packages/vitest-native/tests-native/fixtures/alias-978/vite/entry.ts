// The same requests from the same layout: the "vite" copy is loaded by Vite (an import from the test).
export { file as tsOnly } from "./ts-only.js";
export { file as both } from "./both.js";
export { file as bare } from "#a978-vite/target";
export { file as firstMatch } from "@a978-vite/deep/target";
export { file as slash } from "~a978-vite/target";
export { file as relative } from "./nested/inner";
