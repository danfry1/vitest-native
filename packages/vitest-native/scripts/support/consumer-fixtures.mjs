// Copies a consumer-tests/ fixture into a scratch project, with the files it shares with the
// package's own tests. Every leg of scripts/test-consumers.mjs copies through here: legs that
// listed the shared files themselves drifted, and one ran expo-sdk57 without its svg checks.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const FIXTURES_ROOT = path.join(packageRoot, "consumer-tests");

/** By fixture: each shared file's path in the project, and its source in the package. */
export const SHARED_FILES = {
  "expo-sdk57": {
    // The reader of Expo's runtime surface is the unit test's; this fixture checks the
    // stand-in against SDK 57, installed only here (src/expo-runtime-surface.test.tsx).
    "src/lib/expo-runtime-surface.ts": "tests/support/expo-runtime-surface.ts",
    // The workspace runs this at the newest react-native-svg, this fixture at the floor.
    "src/lib/svg-checks.tsx": "tests/support/svg-checks.tsx",
  },
};

export function copyFixture(fixture, target) {
  fs.cpSync(path.join(FIXTURES_ROOT, fixture), target, { recursive: true });
  for (const [file, source] of Object.entries(SHARED_FILES[fixture] ?? {})) {
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    fs.copyFileSync(path.join(packageRoot, source), path.join(target, file));
  }
}
