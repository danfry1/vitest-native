import { hosts } from "../host-classes.js";
import { buildPressableHostProps } from "./pressableHost.js";

export function createTouchableHighlightMock(React: typeof import("react")) {
  const { hostComponent } = hosts(React);
  const TouchableHighlight = React.forwardRef((allProps: any, ref: any) => {
    // React Native's TouchableHighlight does not read the ARIA state props.
    const {
      "aria-busy": _busy,
      "aria-checked": _checked,
      "aria-disabled": _disabled,
      "aria-expanded": _expanded,
      "aria-selected": _selected,
      ...props
    } = allProps;
    return React.createElement(
      hostComponent("TouchableHighlight"),
      buildPressableHostProps(props, ref, ["accessibilityState"]),
    );
  });
  TouchableHighlight.displayName = "TouchableHighlight";
  return TouchableHighlight;
}
