import { vi } from "vitest";

export function createToastAndroidMock(getOS: () => string) {
  const show = () =>
    vi.fn((): void => {
      if (getOS() !== "android") console.warn("ToastAndroid is not supported on this platform.");
    });
  return {
    show: show(),
    showWithGravity: show(),
    showWithGravityAndOffset: show(),
    SHORT: 0 as const,
    LONG: 1 as const,
    TOP: 0 as const,
    BOTTOM: 1 as const,
    CENTER: 2 as const,
  };
}
