/**
 * The error contract, and the deliberate exceptions to it.
 *
 * Measured before designing this: across the worker boundary Vitest keeps only `name`,
 * `message` and `stack` — `code` and every other own property is dropped. So `code` is
 * for programmatic handling in-process, and the message has to stay self-sufficient.
 * These tests hold that line.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VitestNativeError, VitestNativeTypeError, isVitestNativeError } from "../src/errors.mjs";
import { reactNative } from "../src/plugin.js";
import { validateOptions } from "../src/validate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(here, "..", "src");

describe("the error classes", () => {
  it("prefix the message exactly once, however the caller wrote it", () => {
    expect(new VitestNativeError("INVALID_OPTION", "plain").message).toBe("[vitest-native] plain");
    expect(new VitestNativeError("INVALID_OPTION", "[vitest-native] already").message).toBe(
      "[vitest-native] already",
    );
  });

  it("keep the built-in hierarchy so consumers can still narrow", () => {
    expect(new VitestNativeError("INVALID_OPTION", "x")).toBeInstanceOf(Error);
    // A badly typed option IS a TypeError; flattening everything into one class would
    // lose that.
    expect(new VitestNativeTypeError("INVALID_OPTION", "x")).toBeInstanceOf(TypeError);
    expect(new VitestNativeTypeError("INVALID_OPTION", "x")).toBeInstanceOf(Error);
  });

  it("carry the code and recognise both classes", () => {
    const e = new VitestNativeError("UNSUPPORTED_POOL", "x");
    expect(e.code).toBe("UNSUPPORTED_POOL");
    expect(isVitestNativeError(e)).toBe(true);
    expect(isVitestNativeError(new VitestNativeTypeError("INVALID_OPTION", "x"))).toBe(true);
    expect(isVitestNativeError(new Error("someone else's"))).toBe(false);
  });

  it("append docs to the message, since fields do not reach the reporter", () => {
    const e = new VitestNativeError("JEST_API_UNSUPPORTED", "no equivalent", {
      docs: "https://example/guide",
    });
    expect(e.message).toContain("https://example/guide");
  });

  it("preserve the cause chain", () => {
    const cause = new Error("underlying");
    expect(new VitestNativeError("TRANSFORM_FAILED", "wrapped", { cause }).cause).toBe(cause);
  });

  it("install no cause property when there is no cause", () => {
    // `new Error(msg, { cause: undefined })` installs an own `cause` set to undefined,
    // which a plain `new Error(msg)` does not — enough for some reporters to print an
    // empty cause, and enough to make these errors shaped unlike every other error in
    // the process. Asserting the round trip alone does not catch it, since that passes
    // either way.
    const withoutCause = new VitestNativeError("INVALID_OPTION", "no cause given");
    expect(Object.prototype.hasOwnProperty.call(withoutCause, "cause")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(new Error("baseline"), "cause")).toBe(false);
  });
});

describe("real throw sites", () => {
  it("a bad option throws the typed error with a code", () => {
    try {
      validateOptions({ engine: "nonsense" });
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(isVitestNativeError(e)).toBe(true);
      expect((e as VitestNativeTypeError).code).toBe("INVALID_OPTION");
      expect(e).toBeInstanceOf(TypeError);
    }
  });

  it("an unrecognised name is a different code from a bad type", () => {
    try {
      validateOptions({ hotRuntime: { recycleAfterFile: 1 } });
      expect.unreachable("should have thrown");
    } catch (e) {
      // The distinction matters: one means "you typed the wrong thing", the other
      // "this value is the wrong shape".
      expect((e as VitestNativeTypeError).code).toBe("UNKNOWN_OPTION");
      expect((e as Error).message).toContain("recycleAfterFiles");
    }
  });

  it("the plugin entry point throws the typed error too", () => {
    expect(() => reactNative({ platform: "windows" } as never)).toThrow(VitestNativeTypeError);
  });
});

describe("every message this package throws is attributable", () => {
  /** Source files that throw, excluding the two documented exceptions below. */
  function sourceFiles(dir: string, found: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) sourceFiles(full, found);
      else if (/\.(ts|mjs)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) found.push(full);
    }
    return found.sort();
  }

  // Deliberate exceptions, each for a reason that would be lost if this test simply
  // demanded uniformity:
  //
  //   mocks/apis/*  — reproduce React Native's OWN error strings verbatim
  //                   ("inputRange must have at least 2 elements"), so a suite that
  //                   matches React Native's message keeps working. Prefixing them
  //                   would break that fidelity.
  //   matchers/     — matcher failures use Vitest's matcherHint formatting, which is
  //                   what a user expects an assertion failure to look like. A
  //                   "[vitest-native]" prefix in front of that is noise.
  //   errors.ts     — defines the classes.
  const EXEMPT = [
    path.join("mocks", "apis"),
    // The same, for the errors React Native throws through its `invariant`.
    path.join("mocks", "invariant.ts"),
    path.join("mocks", "components", "DrawerLayoutAndroid.ts"),
    path.join("matchers", ""),
    // Defines the classes.
    path.join("src", "errors.mjs"),
    // explain.mjs wraps somebody else's failure and deliberately keeps the ORIGINAL
    // error's name, so a Babel SyntaxError still reads as a SyntaxError rather than as
    // ours. Adopting the class would overwrite that, and the name is the signal. Its
    // messages already carry the prefix, the package and the fix.
    path.join("native", "explain.mjs"),
  ];

  // Single construction sites allowed a raw Error, matched by their source text:
  //
  //   Jest's isolateModules nesting error — reproduced as Jest throws it, a plain Error
  //     with Jest's message. Vitest's `toThrow(new Error(m))` compares the whole error,
  //     name and own properties included, so a suite written for Jest matches nothing else.
  //   The unistyles preset's errors — the device runtime's own messages (Unistyles'
  //     C++ throws them as plain Errors), so a test asserting on one, or a suite that
  //     fails, reads as the app would. Same reason as mocks/apis.
  //   TurboModuleRegistry.getEnforcing for a module the default runtime (Expo Go) lacks —
  //     React Native's own invariant, name and message, as a device throws it, so code
  //     that catches it (or a test asserting on it) reads as on the device.
  //   Expo's uuidv5 for a namespace that is not a UUID string — mirrors the device's
  //     InvalidNamespaceException message (expo-modules-core's Uuidv5/Exceptions), so tests
  //     can assert it.
  //   jest.replaceProperty's errors (jest-compat/setup.mjs) — jest-mock's own messages as
  //     it throws them, a plain Error, for the same reason as isolateModules above.
  //   The navigation preset's CommonActions.navigateDeprecated without a name —
  //     @react-navigation/routers' own plain Error and message, so a test asserting on
  //     it reads as with the library.
  //   jestMockTransform's setup accessor — generated code inside a user's test file,
  //     which cannot import errors.mjs; it builds the VitestNativeError shape (name and
  //     code) that isVitestNativeError recognises.
  const RAW_ALLOWED = [
    "new Error(message, cause === undefined ? undefined : { cause })",
    "throw new Error(`${name} cannot be nested inside another ${name} or ${other}.`);",
    'throw Object.assign(new Error("[vitest-native] jest.mock() factories need',
    'throw Object.assign(new Error(missing), { name: "Invariant Violation" });',
    "throw new Error(invalidNamespace);",
    "throw new Error(missingName);",
    "return new Error(jestMessage);",
  ];

  it("throws a vitest-native error class, or is an exemption with a stated reason", () => {
    const offenders: string[] = [];
    let converted = 0;
    for (const file of sourceFiles(srcRoot)) {
      // Relative to the package: the checkout's own path can contain a fragment (a
      // worktree named after matchers skipped every file).
      const relative = path.relative(path.dirname(srcRoot), file);
      if (EXEMPT.some((frag) => relative.includes(frag))) continue;
      const text = fs.readFileSync(file, "utf8");
      // Matches CONSTRUCTION, not just `throw new`. The first version of this scan
      // looked for `throw new` and so never saw explain.mjs, which builds its errors and
      // returns them for a caller to throw — leaving the package's two best
      // explanations outside the rule by accident rather than by decision.
      // `new Error()` with no arguments is the stack-capture idiom, not a user-facing
      // error, so it is skipped.
      for (const match of text.matchAll(/new ((?:Vitest)?\w*(?:Type|Syntax)?Error)\(\s*(.?)/g)) {
        if (match[2] === ")") continue;
        const lineStart = text.lastIndexOf("\n", match.index) + 1;
        const lineText = text.slice(lineStart, text.indexOf("\n", match.index));
        if (RAW_ALLOWED.some((snippet) => lineText.includes(snippet))) continue;
        const cls = match[1];
        if (cls === "VitestNativeError" || cls === "VitestNativeTypeError") {
          converted += 1;
          continue;
        }
        const line = text.slice(0, match.index).split("\n").length;
        offenders.push(`${path.relative(srcRoot, file)}:${line} builds a raw ${cls}`);
      }
    }
    // Guards the guard: an empty `offenders` means nothing only if the scan actually
    // reached the throw sites. If the walk or the exemptions ever swallow everything,
    // this fails instead of reporting success.
    expect(converted).toBeGreaterThanOrEqual(15);
    expect(offenders).toEqual([]);
  });
});
