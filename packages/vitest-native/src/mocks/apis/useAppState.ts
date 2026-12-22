import React from "react";

/** React Native's own hook (0.89), over the mock's AppState. */
export function createUseAppStateMock(getAppState: () => any) {
  const subscribe = (onStoreChange: () => void) => {
    const subscription = getAppState().addEventListener("change", onStoreChange);
    return () => subscription.remove();
  };
  const getSnapshot = () => {
    const state = getAppState().currentState;
    return ["active", "background", "inactive", "extension"].includes(state) ? state : "unknown";
  };
  return () => React.useSyncExternalStore(subscribe, getSnapshot);
}
