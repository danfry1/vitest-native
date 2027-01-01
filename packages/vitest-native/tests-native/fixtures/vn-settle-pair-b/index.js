// One of two packages that require each other when called, and declare each other.
exports.name = "real b";
exports.other = () => require("vn-settle-pair-a").name;
