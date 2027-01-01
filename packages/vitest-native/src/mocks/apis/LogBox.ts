import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";

export function createLogBoxMock() {
  return {
    ignoreLogs: mockFn(),
    ignoreAllLogs: mockFn(),
    uninstall: mockFn(),
    install: mockFn(),
    isInstalled: vi.fn(() => false),
    addLog: mockFn(),
    addConsoleLog: mockFn(),
    addException: mockFn(),
    clearAllLogs: mockFn(),
  };
}
