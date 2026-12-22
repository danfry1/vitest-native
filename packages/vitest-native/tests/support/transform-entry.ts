/** A transform cache entry as a worker leaves it: the code, then a line giving its length. */
export const transformEntry = (code: string) => `${code}\n//vitest-native:${code.length}`;
