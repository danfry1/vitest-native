---
next: '0.17'
---

# Roadmap

vitest-native aims to be the best way to test React Native: you add it to a suite, trust what it
tells you, and get the answer quickly, in that order. These are goals, not promises: a goal ships
once it is measured and checked against real apps, and not before. The issues behind each goal,
and how far along they are, are on the
[GitHub milestones](https://github.com/danfry1/vitest-native/milestones).

## Next: 0.17

**Add it to your suite and trust the result.**

- **Libraries behave as they do in your app.** react-native-svg runs as itself under the native
  engine instead of a hand-written stand-in, and every export of React Native will reach the
  libraries that use it.
- **Less carries over between test files.** Under the opt-in [hot runtime](/guide/hot-runtime),
  matchers and React Native Testing Library options set in one file no longer reach later files.
- **Docs that match what you installed.** This site will describe the released version, and the
  setup pages, `init` and `doctor` will give the same advice.
- **Speed you can check.** Warm runs of large suites get faster by not repeating work, and never
  by giving up correctness. The 0.17 release page will report what was measured against Jest, and
  how; this page quotes no number before then.

Follow the work on the [0.17.0 milestone](https://github.com/danfry1/vitest-native/milestone/7).

## Then: 0.18

**Mocks and libraries work as you expect.**

- **A mock reaches every copy of a package.** Under the native engine, a package can load twice in
  one test file, once through Vite and once through Node's `require`, and a `vi.mock` may not
  reach the second copy (see [what `vi.mock` reaches](/guide/mocking#what-vi-mock-reaches)). The
  goal is that each package loads once, as under Jest. It becomes the default only if it passes
  [its comparison on real apps](https://github.com/danfry1/vitest-native/issues/874) and is no
  slower.
- **Real libraries before stand-ins.** Where a library can run as itself, it should. Reanimated is
  next: whether the real library should be the default, in place of its mock.
- **Tests for a development build.** An option to make a native module read as absent, so a suite
  can model a development build instead of Expo Go
  ([#418](https://github.com/danfry1/vitest-native/issues/418)).

Follow the work on the [0.18 milestone](https://github.com/danfry1/vitest-native/milestone/10).

## After that: the hot runtime by default

The [hot runtime](/guide/hot-runtime) keeps workers alive across test files instead of starting a
fresh one for each. It is opt-in and experimental, and it has
[known differences](/guide/hot-runtime#known-differences) from per-file isolation. The goal is to
make it the default once each test file is fully isolated from the files before it on the same
worker, behind its own correctness gate. Until then, a fresh worker per file stays the default.

Follow the work on the
[Hot runtime by default milestone](https://github.com/danfry1/vitest-native/milestone/11).

## Tell us what doesn't work

The plan follows what people run into. Open an issue for anything that doesn't work, a library
that isn't covered, or an error that leaves you unsure what to do. Every issue is read and
answered.

- [Report a bug](https://github.com/danfry1/vitest-native/issues/new?template=bug_report.yml)
- [Request a feature or a library](https://github.com/danfry1/vitest-native/issues/new?template=feature_request.yml)
