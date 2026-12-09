// SDK 58's shape: the runtime installs globals with a fresh class each time it runs
// (installGlobal), so a copy that runs later replaces what was there.
class URL {}

globalThis.__museumExpoURL = URL;
globalThis.__museumExpoRuntimeRuns = (globalThis.__museumExpoRuntimeRuns ?? 0) + 1;
