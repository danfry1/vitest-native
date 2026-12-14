import { carryOver } from "../hot-isolation/carry-over.js";

// The hot-isolation carry-over pair under freshRuntime; see carry-over.ts.
await carryOver({ fresh: true });
