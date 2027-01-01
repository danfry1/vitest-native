import React from "react";
import { vi } from "vitest";
import { hostComponent } from "../host.js";
import { STATUS_BAR_HEIGHT } from "./StatusBar.js";

const DRAWER_STATES = ["Idle", "Dragging", "Settling"];
const top = { position: "absolute", top: 0, left: 0, right: 0 };
const fill = { ...top, bottom: 0 };

/**
 * On Android the host holds the screen and, after it, the navigation view, which takes no
 * touches until the drawer opens. Elsewhere React Native renders a plain view around the
 * children and every method throws.
 */
export function createDrawerLayoutAndroidMock(
  getOS: () => string = () => "android",
): React.ComponentClass<any> {
  return class DrawerLayoutAndroid extends React.Component<any, { drawerOpened: boolean }> {
    static displayName = "DrawerLayoutAndroid";
    static positions = { Left: "left", Right: "right" };

    state = { drawerOpened: false };
    #host = React.createRef<any>();

    #androidOnly =
      (run: (...args: any[]) => unknown) =>
      (...args: any[]) => {
        if (getOS() !== "android")
          throw new Error("DrawerLayoutAndroid is only available on Android");
        return run(...args);
      };

    openDrawer = vi.fn(this.#androidOnly(() => {}));
    closeDrawer = vi.fn(this.#androidOnly(() => {}));
    blur = this.#androidOnly(() => this.#host.current?.blur());
    focus = this.#androidOnly(() => this.#host.current?.focus());
    measure = this.#androidOnly((...args) => this.#host.current?.measure(...args));
    measureInWindow = this.#androidOnly((...args) => this.#host.current?.measureInWindow(...args));
    measureLayout = this.#androidOnly((...args) => this.#host.current?.measureLayout(...args));
    setNativeProps = this.#androidOnly((...args) => this.#host.current?.setNativeProps(...args));

    #opened(drawerOpened: boolean) {
      this.setState({ drawerOpened });
      if (drawerOpened) this.props.onDrawerOpen?.();
      else this.props.onDrawerClose?.();
    }

    render() {
      const View = hostComponent("View");
      const { children, style, renderNavigationView, ...props } = this.props;
      if (getOS() !== "android") {
        const unavailable = { alignSelf: "flex-start", borderColor: "red", borderWidth: 1 };
        return React.createElement(View, { style: [unavailable, style] }, children);
      }
      const { drawerWidth, drawerBackgroundColor = "white", statusBarBackgroundColor } = props;
      const statusBar = (barStyle: object) =>
        statusBarBackgroundColor != null &&
        React.createElement(View, { style: { height: STATUS_BAR_HEIGHT, ...barStyle } });
      return React.createElement(
        hostComponent("AndroidDrawerLayout"),
        {
          ...props,
          ref: this.#host,
          drawerBackgroundColor,
          style: [{ flex: 1, elevation: 16 }, style],
          onDrawerSlide: (event: unknown) => this.props.onDrawerSlide?.(event),
          onDrawerOpen: () => this.#opened(true),
          onDrawerClose: () => this.#opened(false),
          onDrawerStateChanged: ({ nativeEvent }: any) =>
            this.props.onDrawerStateChanged?.(DRAWER_STATES[nativeEvent.drawerState]),
        },
        React.createElement(
          View,
          { style: fill, collapsable: false },
          statusBar({ backgroundColor: statusBarBackgroundColor }),
          children,
        ),
        React.createElement(
          View,
          {
            style: [
              { position: "absolute", top: 0, bottom: 0 },
              { width: drawerWidth, backgroundColor: drawerBackgroundColor },
            ],
            pointerEvents: this.state.drawerOpened ? "auto" : "none",
            collapsable: false,
          },
          renderNavigationView(),
          statusBar({ ...top, backgroundColor: "rgba(0, 0, 0, 0.251)" }),
        ),
      );
    }
  };
}
