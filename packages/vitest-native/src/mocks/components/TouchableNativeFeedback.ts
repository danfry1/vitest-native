import React from "react";
import { hostComponent } from "../host.js";
import { buildPressableHostProps } from "./pressableHost.js";

export function createTouchableNativeFeedbackMock() {
  const TouchableNativeFeedback = React.forwardRef((props: any, ref: any) =>
    React.createElement(
      hostComponent("TouchableNativeFeedback"),
      buildPressableHostProps(props, ref, ["aria-disabled", "accessibilityState"]),
    ),
  );
  TouchableNativeFeedback.displayName = "TouchableNativeFeedback";
  return TouchableNativeFeedback;
}
