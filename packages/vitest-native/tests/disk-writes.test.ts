/**
 * Every write to disk in src goes through writeFileAtomically (src/atomic-write.mjs), or is
 * listed here with the reason no other thread, process or run can read it half-written.
 *
 * Each cache used to build its own temporary name. One made of a pid and a counter was the
 * same in every worker thread, so modules loaded empty on a cold cache (#1069).
 */
import fs from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

const src = path.resolve(__dirname, "../src");

/** Each file's writes, in order, so a new one in a listed file fails too. */
const EXEMPT: Record<string, { writes: string[]; because: string }> = {
  "atomic-write.mjs": {
    writes: ["writeFileSync", "renameSync", "renameSync"],
    because: "the shared write itself",
  },
  "cli/compare-hot-run.ts": {
    writes: ["writeFileSync", "writeFileSync", "writeFileSync", "writeFileSync"],
    because: "files in a temporary directory of its own, and one appended log",
  },
  "cli/compare-run.ts": {
    writes: ["writeFileSync", "writeFileSync", "writeFileSync", "writeFileSync"],
    because: "files in a temporary directory of its own, and reports the user named",
  },
  "cli/index.ts": { writes: ["writeFileSync"], because: "a config the user asked for" },
  "cli/init.ts": { writes: ["writeFileSync"], because: "a config the user asked for" },
  "hang-watch-setup.mjs": {
    writes: ["writeFileSync"],
    because: "one file per worker in a directory of the run's; its reader retries",
  },
  "native/bounded-process.mjs": {
    writes: ["writeFileSync"],
    because: "a random name, created exclusively, passed on once written",
  },
  "native/shared-resolver.mjs": {
    writes: ["appendFileSync", "appendFileSync"],
    because: "the ownership shadow log, appended to for diagnostics",
  },
  "plugin.ts": {
    writes: ["writeFileSync"],
    because: "empties the ownership shadow log, for diagnostics",
  },
};

const WRITES = new Set(
  ["writeFile", "appendFile", "copyFile", "cp", "rename", "link", "symlink"].flatMap((name) => [
    name,
    `${name}Sync`,
  ]),
);
const OPENS = new Set(["open", "openSync"]);

type Node = { type: string; [key: string]: any };

/** The calls in `code` that write to disk. Parsed, so comments and strings can't hide one. */
function writesIn(file: string, code: string): string[] {
  const { program, errors } = parseSync(file, code);
  expect(errors, file).toEqual([]);
  const fsNames = new Map<string, string>();
  const found: string[] = [];
  const visit = (node: Node) => {
    if (
      node.type === "ImportDeclaration" &&
      /^(?:node:)?fs(?:\/promises)?$/.test(node.source.value)
    )
      for (const s of node.specifiers)
        if (s.type === "ImportSpecifier") fsNames.set(s.local.name, s.imported.name);
    if (node.type === "VariableDeclarator" && node.id.type === "ObjectPattern")
      for (const p of node.id.properties)
        if (p.type === "Property" && p.value.type === "Identifier")
          fsNames.set(p.value.name, p.key.name);
    if (node.type === "CallExpression") {
      const { callee } = node;
      const name =
        callee.type === "MemberExpression"
          ? (callee.property.name ?? callee.property.value)
          : fsNames.get(callee.name);
      const flags = node.arguments[1];
      if (
        WRITES.has(name) ||
        name === "createWriteStream" ||
        (OPENS.has(name) && flags && !(flags.type === "Literal" && flags.value === "r"))
      )
        found.push(name);
    }
    for (const value of Object.values(node))
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child.type === "string") visit(child);
  };
  visit(program as unknown as Node);
  return found;
}

const writers = Object.fromEntries(
  fs
    .readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => /\.(?:mjs|cjs|js|tsx?)$/.test(file))
    .sort()
    .map((file) => [file, writesIn(file, fs.readFileSync(path.join(src, file), "utf8"))] as const)
    .filter(([, writes]) => writes.length > 0),
);

it("writes files only through writeFileAtomically, or for a stated reason", () => {
  expect(
    writers,
    "use writeFileAtomically (src/atomic-write.mjs), or say in EXEMPT why nothing can read the file half-written",
  ).toEqual(Object.fromEntries(Object.entries(EXEMPT).map(([file, { writes }]) => [file, writes])));
});

describe("the search for writes", () => {
  it.each([
    [
      "after a string that looks like a comment",
      `const glob = "/*"; fs.writeFileSync(a, b); /* */`,
    ],
    ["imported by name", `import { writeFile } from "node:fs/promises"; writeFile(a, b);`],
    ["imported under another name", `import { renameSync as mv } from "fs"; mv(a, b);`],
    ["taken from fs", `const { writeFileSync: w } = fs; w(a, b);`],
    ["opened for writing", `fs.openSync(path.join(a, b), "w");`],
  ])("finds one %s", (_, code) => {
    expect(writesIn("a.ts", code)).toHaveLength(1);
  });

  it("ignores comments, strings and reads", () => {
    const code = `// fs.writeFileSync(a)\nconst s = "fs.renameSync(a, b)"; fs.openSync(a, "r");`;
    expect(writesIn("a.ts", code)).toEqual([]);
  });
});
