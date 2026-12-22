---
"vitest-native": patch
---

**`hangTimeout`: the message for a stuck test names every `describe` around it.** It left out the outermost one, so `outer > inner > test` was reported as `inner > test`. No action needed.
