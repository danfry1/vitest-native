import React from "react";
import { hostComponent } from "../host.js";

/** A view above the iOS keyboard. Empty, or on Android, it renders nothing. */
export function createInputAccessoryViewMock(
  getOS: () => string = () => "ios",
  useWidth: () => number = () => 390,
) {
  function InputAccessoryView({ children, style, nativeID, backgroundColor }: any) {
    const width = useWidth();
    if (getOS() !== "ios") {
      console.warn("<InputAccessoryView> is only supported on iOS.");
      return null;
    }
    if (React.Children.count(children) === 0) return null;
    return React.createElement(
      hostComponent("RCTInputAccessoryView"),
      { style: [style, { position: "absolute" }], nativeID, backgroundColor },
      React.createElement(
        hostComponent("SafeAreaView"),
        { style: [{ flex: 1 }, { width }] },
        children,
      ),
    );
  }
  InputAccessoryView.displayName = "InputAccessoryView";
  return InputAccessoryView;
}
