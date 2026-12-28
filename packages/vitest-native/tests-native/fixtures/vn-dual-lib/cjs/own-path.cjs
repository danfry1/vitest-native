const path = require("node:path");

exports.joined = require(path.join(__dirname, "cid.cjs")).source;
exports.resolved = require(require.resolve("./cid.cjs")).source;
