/**
 * What the setup pages claim, held to the code: the config `init` writes, and the default
 * engine. The Node row is held by readme-sync.test.ts and requirements-tables.test.ts.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSnippets } from "../scripts/doc-snippets.mjs";
import { renderInitConfig } from "../src/cli/init";
import { REACT_DEDUPE } from "../src/native/react-dedupe.mjs";

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(PACKAGE, "../..");
const read = (file: string) => fs.readFileSync(path.join(REPO, file), "utf8");

/** The code of every fenced block in a page. */
const blocks = (page: string) =>
  [...read(page).matchAll(/^```[^\n]*\n([\s\S]*?)^```$/gm)].map((match) => match[1]);

/** The published pages. Release notes describe the release they are for, so not those. */
const PAGES = execFileSync(
  "git",
  [
    "ls-files",
    "README.md",
    "packages/vitest-native/README.md",
    "website/*.md",
    "website/*.vue",
    "website/*.txt",
  ],
  { cwd: REPO, encoding: "utf8" },
)
  .split("\n")
  .filter((page) => page && !page.startsWith("website/releases/"));

describe("the config the setup pages show", () => {
  it("is the one init writes, on every page that shows it", () => {
    const shown = readSnippets().filter((snippet) => snippet.file === "vitest.config.mts");
    expect(shown.map((snippet) => snippet.page).sort()).toEqual([
      "packages/vitest-native/README.md",
      "website/guide/install.md",
      "website/index.md",
    ]);
    for (const { page, code } of shown) expect(code, page).toBe(renderInitConfig(false));
    expect(blocks("website/public/llms.txt")).toContain(renderInitConfig(false));
  });

  it("is the one init --jest-compat writes, on the jest-compat page", () => {
    const bare = (code: string) => code.replace(/^\s*\/\/.*\n/gm, "");
    expect(blocks("website/guide/jest-compat.md").map(bare)).toContain(
      bare(renderInitConfig(true)),
    );
  });

  it("dedupes the packages the engine does, on every page that sets resolve.dedupe", () => {
    const line = `dedupe: [${REACT_DEDUPE.map((name) => `'${name}'`).join(", ")}]`;
    const shown = PAGES.flatMap((page) =>
      [...read(page).matchAll(/dedupe: \[[^\]]*\]/g)].map((match) => [page, match[0]]),
    );
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).toEqual(shown.map(([page]) => [page, line]));
  });
});

describe("the default engine", () => {
  /** The engines a text calls the default, in the forms the docs have used. */
  const claimedDefaults = (text: string): string[] =>
    [
      /default(?: is)?(?: \*\*| )`(?:engine: ')?(auto|native|mock)\b/gi,
      /default (native|mock) engine/gi,
      /engine: '(auto|native|mock)'[`* ]*\(default\)/gi,
      /^- `'(auto|native|mock)'`? \*?\(default\)/gim,
      /\b(native|mock)(?: engine)? is the [\w-]* ?default/gi,
      /\bdefaults? to `?(?:engine: )?'?(auto|native|mock)\b/gi,
      /\/\/ (?:the )?default\b[^\n]*?\((auto|native|mock)\)/gi,
    ].flatMap((form) => [...text.matchAll(form)].map((match) => match[1].toLowerCase()));

  it("finds each form of the claim", () => {
    const forms = [
      "The default **`engine: 'native'`** needs",
      "the default `native` engine",
      "the default native engine",
      "| `engine: 'native'` *(default)* |",
      "**Native is the zero-config default**",
      "The engine defaults to `native`",
      "reactNative() // default — real React Native (native), when present",
    ];
    for (const form of forms) expect(claimedDefaults(form), form).toEqual(["native"]);
  });

  it("is the same on every page as in the plugin", () => {
    const source = read("packages/vitest-native/src/plugin.ts");
    const engine = /requestedEngine = options\?\.engine \?\? "(\w+)"/.exec(source)?.[1];
    expect(engine).toBe("auto");
    expect(read("packages/vitest-native/src/types.ts")).toContain(
      `Default: '${engine}'.\n   */\n  engine?:`,
    );
    const wrong = PAGES.flatMap((page) =>
      claimedDefaults(read(page))
        .filter((claimed) => claimed !== engine)
        .map((claimed) => `${page}: ${claimed}`),
    );
    expect(wrong).toEqual([]);
    expect(claimedDefaults(read("website/guide/install.md"))).toEqual([engine]);
  });
});
