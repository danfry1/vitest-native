import React from "react";
import { hostComponent } from "../host.js";
import { disabledAccessibility, pressDisabled } from "./disabled.js";

export function createTouchableNativeFeedbackMock() {
  const TouchableNativeFeedback = React.forwardRef((props: any, ref: any) => {
    const {
      disabled: _disabled,
      accessibilityState: _accessibilityState,
      "aria-disabled": _ariaDisabled,
      ...rest
    } = props;
    const disabled = pressDisabled(props, ["aria-disabled", "accessibilityState"]);
    if (disabled) {
      delete rest.onPress;
      delete rest.onPressIn;
      delete rest.onPressOut;
      delete rest.onLongPress;
    }
    return React.createElement(hostComponent("TouchableNativeFeedback"), {
      accessible: true,
      // See pressableHost.ts: disabled must block press under RNTL >=14.
      ...(disabled ? { pointerEvents: "box-none" } : {}),
      ...rest,
      ...disabledAccessibility(props),
      ref,
    });
  });
  TouchableNativeFeedback.displayName = "TouchableNativeFeedback";
  return TouchableNativeFeedback;
}
