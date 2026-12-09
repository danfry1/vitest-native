/**
 * react-native-svg under the native engine, as an app's tests reach it: the package runs
 * as itself (NATIVE_ENGINE_RUNS_PACKAGES), so its whole API is there, and its components
 * render the host tree they render under Jest, through React Native's native-component
 * registry. The hand-written preset that stood in for it lacked most of the API (#716):
 * `SvgXml` rendered no children, and `Filter`, `FeFlood` and `parse` were undefined.
 */
import React from "react";
import { render, screen } from "@testing-library/react-native";
import Svg, { Circle, FeFlood, Filter, parse, SvgXml } from "react-native-svg";
import { describe, expect, it } from "vitest";

function Badge() {
  return (
    <Svg testID="badge" width={24} height={24}>
      <Filter id="glow">
        <FeFlood floodColor="red" />
      </Filter>
      <Circle testID="dot" cx={12} cy={12} r={10} fill="red" />
    </Svg>
  );
}

describe("react-native-svg under the native engine", () => {
  it("renders a drawing with filter primitives as the RNSVG host tree Jest renders", async () => {
    await render(<Badge />);
    expect(screen.getByTestId("badge").type).toBe("RNSVGSvgView");
    const dot = screen.getByTestId("dot");
    expect(dot.type).toBe("RNSVGCircle");
    expect(dot.props).toMatchObject({ cx: 12, cy: 12, r: 10 });
    // Colours are processed into the native form, as on a device and under Jest.
    expect(dot.props.fill).toEqual({ type: 0, payload: 0xffff0000 });
    expect(screen.UNSAFE_getByType(FeFlood)).toBeTruthy();
  });

  it("renders the elements of an XML string", async () => {
    await render(
      <SvgXml
        testID="logo"
        xml={'<svg width="10" height="10"><circle cx="5" cy="5" r="4" fill="blue"/></svg>'}
      />,
    );
    expect(screen.getByTestId("logo").type).toBe("RNSVGSvgView");
    expect(screen.UNSAFE_getByType(Circle).props).toMatchObject({ cx: "5", cy: "5", r: "4" });
  });

  it("serves the package's utilities", () => {
    const ast = parse('<svg width="10"><rect width="4"/></svg>');
    expect(ast?.tag).toBe("svg");
    expect(ast?.children.map((child) => typeof child !== "string" && child.tag)).toEqual(["rect"]);
  });
});
