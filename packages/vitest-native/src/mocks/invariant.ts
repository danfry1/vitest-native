/** Refuses a call with the error React Native's own `invariant` throws. */
export function invariant(condition: unknown, message: string): asserts condition {
  if (condition) return;
  const error = new Error(message);
  error.name = "Invariant Violation";
  throw error;
}
