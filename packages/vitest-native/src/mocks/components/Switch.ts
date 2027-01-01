import React from "react";
import { hostComponent } from "../host.js";

/**
 * React Native copies `disabled` into `accessibilityState`, where React Native Testing
 * Library reads it: on Android in every supported release, on iOS from 0.89. Android's
 * host gets `enabled` in place of `disabled`, which newer Testing Library releases read.
 */
export function createSwitchMock(getOS: () => string, iosCopiesDisabled: boolean) {
  const Switch = React.forwardRef((allProps: any, ref: any) => {
    const { disabled, ...props } = allProps;
    const { accessibilityState } = props;
    const android = getOS() === "android";
    const copied =
      disabled != null &&
      disabled !== accessibilityState?.disabled &&
      (android || iosCopiesDisabled);
    const isDisabled = disabled ?? accessibilityState?.disabled;
    // Real RN Switch exposes accessibilityRole "switch" (RNTL's getByRole('switch')
    // and role assertions depend on it) — caught missing by the cross-check.
    return React.createElement(hostComponent("RCTSwitch"), {
      accessibilityRole: "switch",
      ...props,
      ...(android ? { enabled: isDisabled !== true } : "disabled" in allProps ? { disabled } : {}),
      ...(copied ? { accessibilityState: { ...accessibilityState, disabled } } : {}),
      ref,
    });
  });
  Switch.displayName = "Switch";
  return Switch;
}
