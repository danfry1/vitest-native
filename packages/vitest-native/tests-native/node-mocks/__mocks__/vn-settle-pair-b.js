// Imports, through a helper, the package that depends on the one it mocks, then a second
// file of that package.
import { name } from "../settle-pair-helper";
import "vn-settle-pair-a/second.js";

export { name as seenByMock };
export const source = "__mocks__";
