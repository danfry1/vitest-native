---
"vitest-native": minor
---

**Behaviour change: the hot runtime picks its worker count from the machine.** With no `maxWorkers` set, it runs one worker per performance core where the operating system reports core classes (macOS on Apple silicon), at most 6 until a larger layout is measured, and four elsewhere, as before. On a Mac with 6 performance and 6 efficiency cores it now runs 6 workers instead of 4. The memory plan still bounds the count, and the startup line names how it was chosen, for example `workers: 6 (automatic: 6, one per performance core, at most 6; …)`. To keep four workers, set `test.maxWorkers: 4`; `--maxWorkers` and `VITEST_MAX_WORKERS` still set the count explicitly too.
