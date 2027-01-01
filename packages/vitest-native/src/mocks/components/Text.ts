import React from "react";
import { hostComponent } from "../host.js";
import { disabledAccessibility, pressDisabled } from "./disabled.js";

export function createTextMock() {
  const Text = React.forwardRef((props: any, ref: any) => {
    const {
      onPress,
      onLongPress,
      disabled: _disabled,
      accessibilityRole,
      accessibilityState: _accessibilityState,
      "aria-disabled": _ariaDisabled,
      ...rest
    } = props;
    const disabled = pressDisabled(props, ["aria-disabled", "accessibilityState"]);
    const isPressable = !disabled && (onPress || onLongPress);
    const resolvedRole = accessibilityRole ?? (isPressable ? "link" : undefined);

    return React.createElement(hostComponent("Text"), {
      accessible: true,
      ...rest,
      ...(onPress ? { onPress } : {}),
      ...(onLongPress ? { onLongPress } : {}),
      ...(disabled ? { disabled } : {}),
      ...disabledAccessibility(props),
      ...(resolvedRole ? { accessibilityRole: resolvedRole } : {}),
      ref,
    });
  });
  Text.displayName = "Text";
  return Text;
}
