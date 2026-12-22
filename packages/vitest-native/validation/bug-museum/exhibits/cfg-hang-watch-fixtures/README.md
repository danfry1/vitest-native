# Every test that uses fixtures fails under the hot runtime

- **Class:** config
- **Source:** #1042
- **Fixed by:** #1045
- **Needs:** nothing beyond this repository's install

## The bug

The hang watch, on by default under the hot runtime, adds a `beforeEach` whose parameter was a plain name (`(context) => …`). For a test made with `test.extend`, Vitest reads the first parameter of every hook that runs for it to find the fixtures the hook uses, and refuses one that is not an object destructuring pattern. Each such test failed before it ran, with a `FixtureParseError`.

## Expected behaviour

A test that uses fixtures runs under the hot runtime with the hang watch on, as it does with `hangTimeout: false`.
