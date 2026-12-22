---
"vitest-native": patch
---

**Tests that use fixtures (`test.extend`) run again when `hangTimeout` is on, as it is by default under the hot runtime.** Each one failed before it started, with `FixtureParseError: The 1st argument inside a fixture must use object destructuring pattern`. No action needed; `hangTimeout: false` is no longer needed as a workaround.

Thanks @ycfreeman for reporting this (#1042).
