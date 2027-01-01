import { vi } from "vitest";
import { invariant } from "../invariant.js";
import { flattenImpl } from "../apis/StyleSheet.js";

const CHILD_LAYOUT_PROPS = ["alignItems", "justifyContent"];

/** A ScrollView ref: the scroll methods, and those of any host component. */
function scrollHandle() {
  const handle: Record<string, any> = {
    getScrollResponder: vi.fn(() => handle),
    getNativeScrollRef: vi.fn(() => handle),
  };
  for (const name of [
    "scrollTo",
    "scrollToEnd",
    "flashScrollIndicators",
    "getScrollableNode",
    "getInnerViewNode",
    "getInnerViewRef",
    "scrollResponderZoomTo",
    "scrollResponderScrollNativeHandleToKeyboard",
    "setNativeProps",
    "measure",
    "measureInWindow",
    "measureLayout",
    "focus",
    "blur",
  ])
    handle[name] = vi.fn();
  return handle;
}

export function createScrollViewMock(React: typeof import("react")) {
  const ScrollView = React.forwardRef((props: any, ref: any) => {
    const { children, ...rest } = props;
    const [handle] = React.useState(scrollHandle);
    React.useImperativeHandle(ref, () => handle, [handle]);

    const style = flattenImpl(props.style);
    const misplaced = CHILD_LAYOUT_PROPS.filter((name) => style?.[name] !== undefined);
    invariant(
      misplaced.length === 0,
      `ScrollView child layout (${JSON.stringify(misplaced)}) must be applied through the contentContainerStyle prop.`,
    );

    const contentContainer: Record<string, unknown> = {};
    const contentStyle = [
      props.horizontal && { flexDirection: "row" },
      props.contentContainerStyle,
    ];
    if (contentStyle.some(Boolean)) contentContainer.style = contentStyle.filter(Boolean);
    // React Native reports the content's size from the layout of the view around it.
    if (props.onContentSizeChange)
      contentContainer.onLayout = ({ nativeEvent }: any) =>
        props.onContentSizeChange(nativeEvent.layout.width, nativeEvent.layout.height);

    return React.createElement(
      // The ref is the handle above; the host takes none.
      "RCTScrollView",
      rest,
      props.refreshControl,
      React.createElement("View", contentContainer, children),
    );
  });
  ScrollView.displayName = "ScrollView";
  return ScrollView;
}
