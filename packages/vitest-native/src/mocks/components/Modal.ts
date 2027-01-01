import React from "react";
import { hostComponent } from "../host.js";
import { listContext } from "../list-context.js";

export function createModalMock() {
  const ListContext = listContext(React);
  const Modal = React.forwardRef((props: any, ref: any) => {
    const { visible = true, children, ...rest } = props;
    // A freshly-rendered Modal with visible={false} renders nothing queryable —
    // this matches real RN under react-test-renderer (verified by the cross-check:
    // hidden → child not queryable). (Note: real RN's toBeVisible semantics for
    // Modal children are quirky and RN/RNTL-version-specific, so the cross-check
    // probes Modal by queryability, not toBeVisible.)
    if (!visible) return null;
    // A modal is a screen of its own: a list in it is not inside the list that opened it.
    return React.createElement(
      hostComponent("Modal"),
      { ...rest, visible, ref },
      React.createElement(ListContext.Provider, { value: null }, children),
    );
  });
  Modal.displayName = "Modal";
  return Modal;
}
