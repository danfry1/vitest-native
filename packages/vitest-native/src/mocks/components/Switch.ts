import React from "react";
import { hostComponent } from "../host.js";

/**
 * React Native copies `disabled` into `accessibilityState`, where React Native Testing
 * Library reads it: on Android in every supported release, on iOS from 0.89.
 */
export function createSwitchMock(copiesDisabled: () => boolean) {
  const Switch = React.forwardRef((props: any, ref: any) => {
    // Real RN Switch exposes accessibilityRole "switch" (RNTL's getByRole('switch')
    // and role assertions depend on it) — caught missing by the cross-check.
    const { disabled, accessibilityState } = props;
    const copied =
      disabled != null && disabled !== accessibilityState?.disabled && copiesDisabled();
    return React.createElement(hostComponent("RCTSwitch"), {
      accessibilityRole: "switch",
      ...props,
      ...(copied ? { accessibilityState: { ...accessibilityState, disabled } } : {}),
      ref,
    });
  });
  Switch.displayName = "Switch";
  return Switch;
}
