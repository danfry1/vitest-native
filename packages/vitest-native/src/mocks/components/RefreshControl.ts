import { hosts } from "../host-classes.js";

/** Pull to refresh: each platform's own host, without the props only the other one has. */
export function createRefreshControlMock(
  React: typeof import("react"),
  getOS: () => string = () => "ios",
  iosHost = "PullToRefreshView",
): React.ComponentClass<any> {
  const { hostComponent } = hosts(React);
  return class RefreshControl extends React.Component<any> {
    static displayName = "RefreshControl";

    #onRefresh = () => void this.props.onRefresh?.();

    render() {
      const { enabled, colors, progressBackgroundColor, size, ...shared } = this.props;
      const { tintColor, titleColor, title, ...rest } = shared;
      const android = { enabled, colors, progressBackgroundColor, size };
      const ios = { tintColor, titleColor, title };
      const own = getOS() === "ios" ? ios : android;
      return React.createElement(
        hostComponent(getOS() === "ios" ? iosHost : "AndroidSwipeRefreshLayout"),
        {
          ...rest,
          ...Object.fromEntries(Object.entries(own).filter(([name]) => name in this.props)),
          onRefresh: this.#onRefresh,
        },
      );
    }
  };
}
