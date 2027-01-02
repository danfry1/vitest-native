// An installed package that reads its dependency while it loads, as expo-linking reads
// expo-constants: a mock of it has to be ready before this file runs (#322).
const target = require("dispatch-target-lib");

exports.seen = target.source;
exports.kindSeen = target.kind;
exports.fnSeen = target.fn;
