/**
 * Several worker threads filling an empty transform cache at once, as Vitest's `threads`
 * pool does on a first run. Each thread compiles the same files in the same order, and no
 * thread may load an empty module or lose a temporary file to another. The other cache tests
 * run on one thread, where two writers cannot meet (#1069).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { afterAll, expect, it } from "vitest";
import { COLD_TRANSFORM_BUDGET_MS } from "./support/warm-transform.js";

const THREADS = 4;
const FILES = 100;

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vn-cache-threads-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const thread = `
  import fs from "node:fs";
  import { parentPort, workerData } from "node:worker_threads";
  const { transform, root, files, warm, started, threads } = workerData;
  const lost = [];
  const { renameSync } = fs;
  fs.renameSync = (from, to) => {
    try {
      renameSync(from, to);
    } catch (error) {
      // Windows can refuse to replace a file another thread is reading; that loses nothing.
      if (error.code === "ENOENT") lost.push(from);
      throw error;
    }
  };
  const { transformRN } = await import(transform);
  // Babel is loaded before the threads line up, so that they write at the same time.
  transformRN(warm, fs.readFileSync(warm, "utf8"), root);
  if (Atomics.add(started, 0, 1) + 1 === threads) Atomics.notify(started, 0);
  for (let n; (n = Atomics.load(started, 0)) < threads; ) Atomics.wait(started, 0, n, 1000);
  const empty = files.filter((file) => !transformRN(file, fs.readFileSync(file, "utf8"), root));
  parentPort.postMessage({ empty, lost });
`;

it(
  "gives every thread every module, and loses no thread's write",
  async () => {
    // The temporary directory's name is in each source, so no earlier run cached it.
    const write = (name: string, body: string) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, `// @flow\n// ${dir}\ntype T = string;\n${body}\n`);
      return file;
    };
    const files = Array.from({ length: FILES }, (_, i) =>
      write(`m${i}.js`, `module.exports = (x: T) => x + ${i};`),
    );
    const started = new Int32Array(new SharedArrayBuffer(4));
    const script = path.join(dir, "thread.mjs");
    fs.writeFileSync(script, thread);
    const results = await Promise.all(
      Array.from({ length: THREADS }, (_, i) => {
        const workerData = {
          transform: pathToFileURL(path.join(packageRoot, "src/native/transform.mjs")).href,
          root: packageRoot,
          files,
          warm: write(`warm${i}.js`, "module.exports = 1;"),
          started,
          threads: THREADS,
        };
        const worker = new Worker(script, { workerData, execArgv: [] });
        return new Promise<{ empty: string[]; lost: string[] }>((resolve, reject) => {
          worker.once("message", resolve);
          worker.once("error", reject);
          worker.once("exit", (code) => reject(new Error(`a thread exited with ${code}`)));
        }).finally(() => worker.terminate());
      }),
    );
    expect(results).toEqual(results.map(() => ({ empty: [], lost: [] })));
  },
  COLD_TRANSFORM_BUDGET_MS,
);
