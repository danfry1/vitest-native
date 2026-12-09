/**
 * react-native-svg under the mock engine: the package runs as itself there too
 * (BOTH_ENGINES_RUN_PACKAGES), so a drawing renders the RNSVG* host tree it renders under
 * Jest and under the native engine (tests-native/svg.test.tsx), and the exports the
 * hand-written preset lacked are there (#716).
 */
import React from "react";
import { render, screen } from "@testing-library/react-native";
import Svg, { Circle, FeFlood, Filter, SvgXml } from "react-native-svg";
import { describe, expect, it } from "vitest";

type Host = { type: string; props: Record<string, unknown>; children: Host[] | null };

function types(node: Host | Host[] | null | string): string[] {
  if (!node || typeof node === "string") return [];
  if (Array.isArray(node)) return node.flatMap(types);
  return [node.type, ...types(node.children)];
}

describe("react-native-svg under the mock engine", () => {
  it("renders a drawing with filter primitives as the RNSVG host tree", async () => {
    await render(
      <Svg testID="badge" width={24} height={24}>
        <Filter id="glow">
          <FeFlood floodColor="red" />
        </Filter>
        <Circle testID="dot" cx={12} cy={12} r={10} fill="red" />
      </Svg>,
    );
    expect(types(screen.toJSON() as Host)).toEqual([
      "RNSVGSvgView",
      "RNSVGGroup",
      "RNSVGFilter",
      "RNSVGFeFlood",
      "RNSVGCircle",
    ]);
    expect(screen.getByTestId("dot").props.fill).toEqual({ type: 0, payload: 0xffff0000 });
  });

  it("renders the elements of an XML string", async () => {
    await render(<SvgXml xml={'<svg width="10"><circle cx="5" cy="5" r="4"/></svg>'} />);
    expect(types(screen.toJSON() as Host)).toEqual(["RNSVGSvgView", "RNSVGGroup", "RNSVGCircle"]);
  });
});
