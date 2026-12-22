// The one way this package writes a file that another thread, process or run may read:
// whole, or not at all. tests/disk-writes.test.ts fails for a write that goes around it.
import crypto from "node:crypto";
import fs from "node:fs";

/** What Windows answers when the file being replaced exists or is open elsewhere. */
const REFUSED = new Set(["EEXIST", "EPERM", "EACCES"]);

function holds(file, contents) {
  try {
    return fs.readFileSync(file, "utf8") === contents;
  } catch {
    return false;
  }
}

/**
 * Write `contents` to `file` through a temporary file beside it and a rename, so a reader
 * sees the old file or the new one, never part of one.
 *
 * The temporary name is random. Worker threads share a pid, containers sharing a cache can
 * too, and each has its own copy of a module, so a name made of a pid and a counter repeats:
 * one writer then empties the file another is publishing (#1069).
 */
export function writeFileAtomically(file, contents, { mode = 0o666 } = {}) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, contents, { mode });
    try {
      fs.renameSync(temporary, file);
    } catch (error) {
      if (!REFUSED.has(error?.code)) throw error;
      // Another writer published the same contents first, and a reader may have them open.
      if (holds(file, contents)) fs.rmSync(temporary, { force: true });
      else if (process.platform === "win32") {
        fs.rmSync(file, { force: true });
        fs.renameSync(temporary, file);
      } else throw error;
    }
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}
