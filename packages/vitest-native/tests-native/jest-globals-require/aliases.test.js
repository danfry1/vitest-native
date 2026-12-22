// jest.requireActual of an aliased request loads the file an import of it gets, under
// either engine. Under the mock engine no require hook applies the aliases, so
// jest-compat's registry applies them itself, by Vite's rules (#978).
import * as shortFirst from "@a978-node/deep/target";
import * as regex from "#a978-node/target";
import * as slash from "~a978-node/target";
import * as relative from "rel-a978-node/target";

test("a string alias: the first that matches, as for the import", () => {
  expect(shortFirst.file).toBe("str-short/deep/target.ts");
  expect(jest.requireActual("@a978-node/deep/target").file).toBe(shortFirst.file);
});

test("a RegExp alias", () => {
  expect(jest.requireActual("#a978-node/target").file).toBe(regex.file);
});

test("a string alias whose find and replacement end in a slash", () => {
  expect(slash.file).toBe("slash-target/target.ts");
  expect(jest.requireActual("~a978-node/target").file).toBe(slash.file);
});

test("a relative replacement, against the importer", () => {
  expect(relative.file).toBe("jest-globals-require/rel/target.ts");
  expect(jest.requireActual("rel-a978-node/target").file).toBe(relative.file);
});
