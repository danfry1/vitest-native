import { hosts } from "../host-classes.js";

export function createRefreshControlMock(React: typeof import("react")) {
  const { hostComponent } = hosts(React);
  const RefreshControl = React.forwardRef((props: any, ref: any) => {
    return React.createElement(hostComponent("RefreshControl"), { ...props, ref });
  });
  RefreshControl.displayName = "RefreshControl";
  return RefreshControl;
}
