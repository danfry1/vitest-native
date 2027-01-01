import { disabledAccessibility, pressDisabled, type PressDisabledBy } from "./disabled.js";

// Shared host-prop builder for the press-responder components — Pressable and the
// Touchable* family. They all need the same wiring so RNTL's recommended
// `userEvent.press(...)` actually fires onPress:
//
// userEvent drives a press through the responder sequence (responderGrant →
// responderRelease), NOT a direct `press` event — exactly like a real device, and
// how real RN translates touches into onPress. So the host must (a) claim the
// responder via `onStartShouldSetResponder`, and (b) translate grant/release into
// onPressIn / onPress + onPressOut. We ALSO keep onPress directly on the host so the
// simpler `fireEvent.press(...)` (which invokes the onPress prop) keeps working.
//
// Disabled components claim nothing and carry no press handlers — matching real RN,
// so neither userEvent nor fireEvent fires. `disabled` is also folded into
// accessibilityState (what RNTL's toBeDisabled / byRole rely on). `by` names the other
// props that stop this component's presses (disabled.ts).
export function buildPressableHostProps(
  props: any,
  ref: any,
  by?: PressDisabledBy,
): Record<string, any> {
  const {
    disabled: _disabled,
    accessibilityState: _accessibilityState,
    "aria-disabled": _ariaDisabled,
    onPress,
    onPressIn,
    onPressOut,
    onLongPress,
    ...rest
  } = props;
  const disabled = pressDisabled(props, by);

  const pressProps = disabled
    ? {}
    : {
        onStartShouldSetResponder: () => true,
        onResponderGrant: (e: any) => onPressIn?.(e),
        onResponderRelease: (e: any) => {
          onPress?.(e);
          onPressOut?.(e);
        },
        onPress,
        onPressIn,
        onPressOut,
        onLongPress,
      };

  return {
    accessible: true,
    // Disabled controls must not be touch targets. Host-prop stripping alone is not
    // enough under RNTL >=14 (findEventHandlerFromFiber re-finds onPress on the
    // composite mock); pointerEvents makes isEventEnabled() block the press. "box-none"
    // blocks this host alone: a pressable inside it still works, as in React Native.
    ...(disabled ? { pointerEvents: "box-none" } : {}),
    ...pressProps,
    ...rest,
    ...disabledAccessibility(props),
    ref,
  };
}
