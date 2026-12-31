/**
 * The mock conformance probe (docs/mock-conformance-gate.md in the planning repository):
 * checks a module as the engine serves it against the contract its installed package
 * declares (scripts/conformance/extract-contract.mjs). Every declared export must exist with
 * its kind; every function is called with arguments made from its parameter types (a hook,
 * `use*`, inside a render) and what it returns must have the declared shape: each member
 * present with its kind, nominal types such as Reanimated's SharedValue checked whole.
 *
 * A waiver (`{ export, path?, reason, issue }`) accepts one failure; a waiver that no
 * longer fails is itself a failure, so the list cannot go stale. Members the module gives
 * beyond the declared ones are reported, not failed.
 */
import React from "react";
import { Text } from "react-native";
import { render } from "@testing-library/react-native";
import { it } from "vitest";
import {
  describeShape,
  differences,
  extras,
  type Contract,
  type ExportContract,
  type Shape,
} from "./shape";
import { waiverProblems, waiversFor } from "./waivers";

export interface Waiver {
  export: string;
  path?: string;
  reason: string;
  issue: string;
  /** The release that dropped the export: the waiver does not apply from it on. */
  before?: string;
}
export interface ProbeOptions {
  /** Arguments for exports whose parameter types cannot make working ones. */
  args?: Record<string, () => unknown[]>;
  /** Exports not to call (still checked for presence and kind), with why. */
  noCall?: Record<string, string>;
  /** What hooks render inside (a provider the library needs). */
  wrapper?: (children: React.ReactNode) => React.ReactElement;
}

/** A value for a parameter of `shape`. */
function argument(shape: Shape): unknown {
  switch (shape.kind) {
    case "number":
      return 0;
    case "string":
      return "";
    case "boolean":
      return false;
    case "array":
      return [];
    case "function":
      // A callback that answers something: an updater (useAnimatedStyle's) returns an object.
      return () => ({});
    case "object":
      return Object.fromEntries(
        Object.entries(shape.members ?? {})
          .filter(([, member]) => !member.optional)
          .map(([name, member]) => [name, argument({ ...member, members: undefined })]),
      );
    default:
      // Any, unknown or a type parameter: an object, which most generic functions pass on.
      return {};
  }
}

/** Arguments for `contract`'s required parameters. */
function argumentsFor(contract: ExportContract): unknown[] {
  const parameters = contract.parameters ?? [];
  const last = parameters.reduce((at, p, i) => (p.optional ? at : i), -1);
  return parameters.slice(0, last + 1).map(argument);
}

/** Renders `call` as a hook and returns what it gave, or throws what it threw. */
async function inRender(
  call: () => unknown,
  wrapper: ProbeOptions["wrapper"] = (children) => <>{children}</>,
): Promise<unknown> {
  let given: unknown;
  let thrown: unknown;
  function Probe() {
    try {
      given = call();
    } catch (error) {
      thrown = error;
    }
    return <Text>probe</Text>;
  }
  await render(wrapper(<Probe />));
  if (thrown !== undefined) throw thrown;
  return given;
}

const COMPONENT_TYPES = new Set(["ReactElement", "ReactNode", "Element", "JSX.Element"]);

/** A declared function that is a component: capitalised, or returning an element. */
const isComponent = (name: string, declared: ExportContract) =>
  /^[A-Z]/.test(name) || (!!declared.returns?.type && COMPONENT_TYPES.has(declared.returns.type));

/**
 * What differs between `module[name]` and its declared contract, one line each. What it
 * cannot check goes to `report.unchecked`, and members beyond the declared ones to
 * `report.extra`. A function that throws when called differs: its return goes unchecked.
 */
export async function checkExport(
  module: Record<string, unknown>,
  name: string,
  declared: ExportContract,
  options: ProbeOptions,
  report: { unchecked: string[]; extra: string[] },
): Promise<string[]> {
  const found: string[] = [];
  if (!(name in module)) {
    found.push(`${name}: missing, declared ${describeShape(declared)}`);
  } else {
    const value = module[name];
    if (declared.kind === "class") {
      // A class component may be served as an exotic object (forwardRef, memo), which
      // renders the same; it is checked as a component, not constructed.
      const component =
        typeof value === "object" && value !== null && "$$typeof" in (value as object);
      if (component) {
        report.unchecked.push(`${name} (a component, served as an exotic object)`);
      } else if (typeof value !== "function") {
        found.push(`${name}: is ${typeof value}, declared class`);
      }
    } else if (declared.kind === "function") {
      if (typeof value === "string" && isComponent(name, declared)) {
        // A host component's name, as a library's own Jest mock often serves a view
        // (`KeyboardProvider: "KeyboardProvider"`): a valid element type that renders.
        report.unchecked.push(`${name} (a host component, "${value}")`);
      } else if (typeof value !== "function") {
        // A component may be an exotic object (forwardRef, memo): checked, not called.
        found.push(...differences(value, { kind: "function" }, name));
        if (found.length === 0) report.unchecked.push(`${name} (a component)`);
      } else if (options.noCall?.[name] !== undefined) {
        report.unchecked.push(`${name} (${options.noCall[name]})`);
      } else if (isComponent(name, declared)) {
        report.unchecked.push(`${name} (a component)`);
      } else {
        const args = options.args?.[name]?.() ?? argumentsFor(declared);
        const call = () => (value as (...a: unknown[]) => unknown)(...args);
        try {
          const given = /^use[A-Z]/.test(name) ? await inRender(call, options.wrapper) : call();
          if (declared.returns) {
            // The overload whose return the result matches, else the last one's differences.
            const shapes = [declared.returns, ...(declared.alsoReturns ?? [])];
            const matching = shapes.find((shape) => differences(given, shape, "").length === 0);
            const against = matching ?? declared.returns;
            found.push(...differences(given, against, `${name}()`));
            report.extra.push(...extras(given, against, `${name}()`));
          }
        } catch (error) {
          // A throw leaves the return unchecked, so it fails like any other difference:
          // a function that rejects the arguments made up for it needs working ones
          // (`args`) or a `noCall` entry saying why.
          found.push(`${name}(): threw: ${String((error as Error)?.message ?? error)}`);
        }
      }
    } else {
      found.push(...differences(value, declared, name));
      report.extra.push(...extras(value, declared, name));
    }
  }
  return found;
}

/** Registers one test per declared export of `contract`, against `module`. */
export function probeModule(
  module: Record<string, unknown>,
  contract: Contract,
  allWaivers: Waiver[],
  options: ProbeOptions = {},
): void {
  const waivers = waiversFor(allWaivers, contract.version);
  const used = new Set<Waiver>();
  const report: { unchecked: string[]; extra: string[] } = { unchecked: [], extra: [] };

  const waive = (name: string, found: string[]) =>
    found.filter((line) => {
      const waiver = waivers.find(
        (w) => w.export === name && (w.path === undefined || line.startsWith(w.path)),
      );
      if (waiver) used.add(waiver);
      return !waiver;
    });

  for (const [name, declared] of Object.entries(contract.exports)) {
    it(`${contract.package} ${contract.version}: ${name}`, async () => {
      const found = await checkExport(module, name, declared, options, report);
      const remaining = waive(name, found);
      // One line per difference, in full: an array in an assertion message is truncated.
      if (remaining.length > 0)
        throw new Error(`differs from the declared API:\n${remaining.join("\n")}`);
    });
  }

  it(`${contract.package}: every waiver names an issue or a permanent reason`, () => {
    const problems = waiverProblems(allWaivers);
    if (problems.length > 0)
      throw new Error(`waivers without a tracked issue:\n${problems.join("\n")}`);
  });

  it(`${contract.package}: every waiver still applies`, () => {
    const stale = waivers.filter((w) => !used.has(w)).map((w) => `${w.export} ${w.path ?? ""}`);
    if (report.unchecked.length > 0 || report.extra.length > 0) {
      console.info(
        `[conformance] ${contract.package} ${contract.version}: ` +
          `${Object.keys(contract.exports).length} exports; ` +
          `not called: ${report.unchecked.length}; beyond the types: ${report.extra.length}\n` +
          report.unchecked.map((line) => `  not called: ${line}`).join("\n") +
          (report.extra.length ? `\n  beyond the types: ${report.extra.join(", ")}` : ""),
      );
    }
    // One line per waiver, in full: an array in an assertion message is truncated.
    if (stale.length > 0) {
      throw new Error(`waivers that no longer fail (remove them):\n${stale.join("\n")}`);
    }
  });
}
