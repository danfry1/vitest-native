// Installed packages the dispatch and nodeMocks tests need, built in node_modules for the
// run rather than declared as nested `file:` dependencies, which bun records differently
// on Windows (a frozen install failed there):
// - `dispatch-consumer-lib`, an installed package whose require reaches the top-level
//   fixtures (dispatch-target-lib and its siblings) from node_modules, as Node walks up;
// - `dispatch-nested-lib`, with its own nested copy of dispatch-target-lib
//   (fixtures/dispatch-target-lib-v2);
// - `vn-installed-ts-lib`, an installed package that ships TypeScript source (#544);
// - `vn-shadow-esm`, an installed ES-module package that binds `Symbol` (#1002);
// - `vn-esm-only-lib`, an ES-module package whose subpath has an `import` condition only,
//   so `require` cannot resolve it, and `vn-esm-only-consumer`, which imports it (#896);
// - `vn-esm-only-nested-consumer`, with its own nested copy of vn-esm-only-lib
//   (fixtures/vn-esm-only-lib-v2), and the dual-package consumers and copies beside it
//   (vn-dual-*, vn-esm-only-lib-v3) (#898);
// - `vn-esm-only-linked-consumer`, whose copy of vn-esm-only-lib links outside
//   node_modules (#899);
// - `vn-orig-lib`, linked under an alias as pnpm installs one, and `vn-alias-consumer`,
//   with an aliased copy of its own (#917), and `vn-alias-reader`, whose manifest declares
//   npm aliases and `#` imports of packages it does not hold;
// - `vn-cjs-lib`, a CommonJS package, `vn-cjs-consumer`, an ES module importing it, and
//   `vn-cjs-holder`, which holds a second copy of it (#917);
// - `vn-settle-consumer`, which declares its dependencies and reads them while it loads,
//   `vn-settle-middle` between it and another, `vn-settle-broken`, whose `__mocks__` files
//   throw or cannot be served and whose `getter.js` has an export that throws, and
//   `vn-settle-pair-a` and `-b`, which declare each other (#322).
//
// Several configs run at once (scripts/run-scripts.mjs), and each runs this setup. A
// package already built from the current fixtures (its stamp matches) is left alone:
// replacing it on every run, by removing and renaming directories in the shared
// node_modules, made other runs starting at the same moment find no test files at all
// (about one run in five under three concurrent runs). Only a missing or outdated package
// is rebuilt, in a temporary directory renamed into place; nothing removes it afterwards,
// since node_modules is not committed and the next change replaces it.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "..", "fixtures");
const modules = path.resolve(here, "../..", "node_modules");
const STAMP = ".vn-fixture-stamp";

/** A hash of every file under the given fixture directories: the package's version. */
function stampOf(sources: string[]): string {
  const hash = crypto.createHash("sha256");
  const walk = (dir: string, rel: string) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const name = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(abs, name);
      else hash.update(name).update("\0").update(fs.readFileSync(abs)).update("\0");
    }
  };
  for (const source of sources) walk(path.join(fixtures, source), source);
  return hash.digest("hex");
}

/** Whether `dir` holds a build stamped `stamp` (none yet, or an older one: no). */
function current(dir: string, stamp: string): boolean {
  const file = path.join(dir, STAMP);
  return fs.existsSync(file) && fs.readFileSync(file, "utf8") === stamp;
}

function place(name: string, sources: string[], build: (dir: string) => void) {
  const target = path.join(modules, name);
  const stamp = stampOf(sources);
  if (current(target, stamp)) return;
  const staging = `${target}.${process.pid}.${Date.now()}.tmp`;
  build(staging);
  fs.writeFileSync(path.join(staging, STAMP), stamp);
  // Rename first, without removing anything: if the target exists, another run may have
  // built the same thing a moment ago.
  if (!fs.existsSync(target)) {
    try {
      fs.renameSync(staging, target);
      return;
    } catch (error) {
      if (!fs.existsSync(target)) throw error;
    }
  }
  if (current(target, stamp)) {
    fs.rmSync(staging, { recursive: true, force: true });
    return;
  }
  // Outdated (the fixtures changed): replace it. Rare, so the brief gap is acceptable.
  fs.rmSync(target, { recursive: true, force: true });
  try {
    fs.renameSync(staging, target);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    if (!current(target, stamp)) throw error;
  }
}

/** Link `target` as `name` in the node_modules directory `at`, unless it is there. */
function linkOnce(target: string, at: string, name = "vn-aliased-lib") {
  fs.mkdirSync(at, { recursive: true });
  try {
    fs.symlinkSync(target, path.join(at, name), "junction");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export function setup() {
  place("vn-installed-ts-consumer", ["vn-installed-ts-consumer"], (dir) =>
    fs.cpSync(path.join(fixtures, "vn-installed-ts-consumer"), dir, { recursive: true }),
  );
  place("vn-installed-ts-lib", ["vn-installed-ts-lib"], (dir) =>
    fs.cpSync(path.join(fixtures, "vn-installed-ts-lib"), dir, { recursive: true }),
  );
  place("vn-shadow-esm", ["vn-shadow-esm"], (dir) =>
    fs.cpSync(path.join(fixtures, "vn-shadow-esm"), dir, { recursive: true }),
  );
  for (const name of ["vn-esm-only-lib", "vn-esm-only-consumer"]) {
    place(name, [name], (dir) => fs.cpSync(path.join(fixtures, name), dir, { recursive: true }));
  }
  place(
    "vn-esm-only-nested-consumer",
    ["vn-esm-only-nested-consumer", "vn-esm-only-lib-v2"],
    (dir) => {
      fs.cpSync(path.join(fixtures, "vn-esm-only-nested-consumer"), dir, { recursive: true });
      fs.cpSync(
        path.join(fixtures, "vn-esm-only-lib-v2"),
        path.join(dir, "node_modules", "vn-esm-only-lib"),
        { recursive: true },
      );
    },
  );
  for (const name of ["vn-dual-lib", "vn-dual-consumer"]) {
    place(name, [name], (dir) => fs.cpSync(path.join(fixtures, name), dir, { recursive: true }));
  }
  for (const [name, copy, lib] of [
    ["vn-dual-nested-consumer", "vn-dual-lib-v2", "vn-dual-lib"],
    ["vn-esm-only-dual-consumer", "vn-esm-only-lib-v3", "vn-esm-only-lib"],
  ]) {
    place(name, [name, copy], (dir) => {
      fs.cpSync(path.join(fixtures, name), dir, { recursive: true });
      fs.cpSync(path.join(fixtures, copy), path.join(dir, "node_modules", lib), {
        recursive: true,
      });
    });
  }
  // Its copy is a link to a directory outside node_modules, as a workspace or `file:`
  // dependency is (#899).
  place("vn-esm-only-linked-consumer", ["vn-esm-only-linked-consumer"], (dir) => {
    fs.cpSync(path.join(fixtures, "vn-esm-only-linked-consumer"), dir, { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
    fs.symlinkSync(
      path.join(fixtures, "vn-esm-only-lib-v2"),
      path.join(dir, "node_modules", "vn-esm-only-lib"),
      "junction",
    );
  });
  // An npm alias as pnpm installs it: a link under the alias to a package whose real path
  // has its own name, one beside the root-mocks-esm tests and one in the consumer (#917).
  place("vn-orig-lib", ["vn-orig-lib"], (dir) =>
    fs.cpSync(path.join(fixtures, "vn-orig-lib"), dir, { recursive: true }),
  );
  place("vn-alias-consumer", ["vn-alias-consumer", "vn-orig-lib"], (dir) => {
    fs.cpSync(path.join(fixtures, "vn-alias-consumer"), dir, { recursive: true });
    const nested = path.join(dir, "node_modules");
    fs.cpSync(path.join(fixtures, "vn-orig-lib"), path.join(nested, "vn-orig-lib"), {
      recursive: true,
    });
    linkOnce(path.join(modules, "vn-alias-consumer/node_modules/vn-orig-lib"), nested);
  });
  linkOnce(path.join(modules, "vn-orig-lib"), path.join(here, "../root-mocks-esm/node_modules"));
  linkOnce(path.join(modules, "vn-cjs-lib"), modules, "vn-peer-alias");
  place("vn-alias-reader", ["vn-alias-reader"], (dir) => {
    fs.cpSync(path.join(fixtures, "vn-alias-reader"), dir, { recursive: true });
    const nested = path.join(dir, "node_modules");
    linkOnce(path.join(modules, "dispatch-target-lib"), nested, "vn-aliased-target");
    linkOnce(path.join(modules, "vn-dual-lib"), nested, "vn-aliased-dual");
  });
  // A CommonJS package an installed ES module imports, and a second copy of it, which a
  // project directory resolves.
  place("vn-cjs-lib", ["vn-cjs-lib"], (dir) =>
    fs.cpSync(path.join(fixtures, "vn-cjs-lib"), dir, { recursive: true }),
  );
  place("vn-cjs-consumer", ["vn-cjs-consumer"], (dir) =>
    fs.cpSync(path.join(fixtures, "vn-cjs-consumer"), dir, { recursive: true }),
  );
  place("vn-cjs-holder", ["vn-cjs-lib"], (dir) =>
    fs.cpSync(path.join(fixtures, "vn-cjs-lib"), path.join(dir, "node_modules/vn-cjs-lib"), {
      recursive: true,
    }),
  );
  linkOnce(
    path.join(modules, "vn-cjs-holder/node_modules/vn-cjs-lib"),
    path.join(here, "../root-mocks-esm/nested/node_modules"),
    "vn-cjs-lib",
  );
  for (const name of [
    "vn-settle-broken",
    "vn-settle-consumer",
    "vn-settle-middle",
    "vn-settle-pair-a",
    "vn-settle-pair-b",
  ]) {
    place(name, [name], (dir) => fs.cpSync(path.join(fixtures, name), dir, { recursive: true }));
  }
  place("dispatch-consumer-lib", ["dispatch-consumer-lib"], (dir) =>
    fs.cpSync(path.join(fixtures, "dispatch-consumer-lib"), dir, { recursive: true }),
  );
  place("dispatch-nested-lib", ["dispatch-nested-lib", "dispatch-target-lib-v2"], (dir) => {
    fs.cpSync(path.join(fixtures, "dispatch-nested-lib"), dir, { recursive: true });
    fs.cpSync(
      path.join(fixtures, "dispatch-target-lib-v2"),
      path.join(dir, "node_modules", "dispatch-target-lib"),
      { recursive: true },
    );
  });
}
