import { vi } from "vitest";

type ColorScheme = "light" | "dark";

/** Resting colour scheme, written once — see Keyboard.ts for why not twice. */
const RESTING_SCHEME: ColorScheme = "light";

/**
 * "unspecified" (and "auto", from React Native 0.89) hands the choice back to the
 * device, so the scheme becomes the device's own: here, the resting one.
 */
export function resolveColorScheme(scheme: unknown): ColorScheme {
  return scheme === "light" || scheme === "dark" ? scheme : RESTING_SCHEME;
}

export function createAppearanceMock() {
  let colorScheme: ColorScheme = RESTING_SCHEME;
  const listeners = new Set<Function>();

  return {
    getColorScheme: vi.fn(() => colorScheme),
    setColorScheme: vi.fn((scheme: string) => {
      colorScheme = resolveColorScheme(scheme);
      listeners.forEach((fn) => fn({ colorScheme }));
    }),
    addChangeListener: vi.fn((listener: Function) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    }),
    _reset: () => {
      colorScheme = RESTING_SCHEME;
      listeners.clear();
    },
  };
}
