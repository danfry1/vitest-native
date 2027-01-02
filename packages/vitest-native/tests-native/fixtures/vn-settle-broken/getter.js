// An export that throws when it is read, as an automock of this file reads it.
Object.defineProperty(exports, "__esModule", { value: true });
exports.before = "real";
// The form Node reads an export name from.
var missing;
Object.defineProperty(exports, "broken", {
  enumerable: true,
  get: function () {
    return missing.brokenGetter;
  },
});
exports.after = "real";
