// How a component decides it is disabled. React Native reads three props, and the
// components differ in which of them stop a press, so each mock names its own.

/** What besides the `disabled` prop stops a component's presses when `disabled` is unset. */
export type PressDisabledBy = readonly ("aria-disabled" | "accessibilityState")[];

/** `disabled`, else the first of `by` that is set. */
export function pressDisabled(props: any, by: PressDisabledBy = []): boolean | undefined {
  let disabled = props.disabled;
  if (by.includes("aria-disabled")) disabled ??= props["aria-disabled"];
  if (by.includes("accessibilityState")) disabled ??= props.accessibilityState?.disabled;
  return disabled ?? undefined;
}

/**
 * The accessibility props a host gets, as React Native resolves them: a set `disabled`
 * prop wins over `aria-disabled` and `accessibilityState.disabled`, also when it is false.
 * React Native Testing Library reads `aria-disabled` first, so an overruled one is dropped.
 */
export function disabledAccessibility(props: any): Record<string, any> {
  const { disabled, accessibilityState, "aria-disabled": ariaDisabled } = props;
  const state =
    disabled || (disabled != null && accessibilityState?.disabled)
      ? { ...accessibilityState, disabled }
      : accessibilityState;
  return {
    ...(state ? { accessibilityState: state } : {}),
    ...(disabled == null && ariaDisabled !== undefined ? { "aria-disabled": ariaDisabled } : {}),
  };
}
