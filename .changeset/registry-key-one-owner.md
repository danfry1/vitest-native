---
"vitest-native": patch
---

**Native engine: a run whose Vitest process resolves `react-native` differently from plain Node now reuses React Native's precompiled modules instead of loading React Native file by file.** Before, they were saved where that process never looked, so every run compiled them again and warned `bounded compiler completed without a usable cache entry`. No action needed.

- React Native's and the libraries' precompiled modules are saved under the key of the files they were built from, and the run reads them there.
- Not covered: such a run still starts one short compiler process (about 40 ms) each time it looks them up; it compiles nothing when they are current.
