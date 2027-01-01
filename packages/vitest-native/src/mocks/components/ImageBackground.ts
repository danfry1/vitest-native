import React from "react";
import { hostComponent } from "../host.js";
import { flattenImpl } from "../apis/StyleSheet.js";

const absoluteFill = { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 };

/** A view with an image filling it: `style` is the view's, every other prop the image's. */
export function createImageBackgroundMock(): React.ComponentClass<any> {
  return class ImageBackground extends React.Component<any> {
    static displayName = "ImageBackground";
    #view = React.createRef<any>();

    setNativeProps(props: object) {
      this.#view.current?.setNativeProps(props);
    }

    render() {
      const { children, style, imageStyle, imageRef, importantForAccessibility, ...image } =
        this.props;
      const { width, height } = flattenImpl(style) ?? {};
      return React.createElement(
        hostComponent("View"),
        {
          accessibilityIgnoresInvertColors: true,
          importantForAccessibility,
          style,
          ref: this.#view,
        },
        React.createElement(hostComponent("Image"), {
          ...image,
          importantForAccessibility,
          style: [absoluteFill, { width, height }, imageStyle],
          ref: imageRef,
        }),
        children,
      );
    }
  };
}
