import { hosts } from "../host-classes.js";
import { buildPressableHostProps } from "./pressableHost.js";

export function createTouchableWithoutFeedbackMock(React: typeof import("react")) {
  const { hostComponent } = hosts(React);
  const TouchableWithoutFeedback = React.forwardRef((props: any, ref: any) =>
    React.createElement(
      hostComponent("TouchableWithoutFeedback"),
      // React Native falls back to the other props for an explicit null only.
      buildPressableHostProps(
        props,
        ref,
        props.disabled === null ? ["aria-disabled", "accessibilityState"] : [],
      ),
    ),
  );
  TouchableWithoutFeedback.displayName = "TouchableWithoutFeedback";
  return TouchableWithoutFeedback;
}
