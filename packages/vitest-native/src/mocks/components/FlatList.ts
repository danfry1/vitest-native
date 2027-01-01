import type React from "react";
import { vi } from "vitest";
import { hosts } from "../host-classes.js";
import { invariant } from "../invariant.js";
import { createVirtualizedListMock, defaultKeyExtractor } from "./VirtualizedList.js";

const isArrayLike = (data: any) => data != null && typeof Object(data).length === "number";

/** `FlatList`: a `VirtualizedList` over an array, which may lay its items out in columns. */
export function createFlatListMock(
  React: typeof import("react"),
  VirtualizedList: React.ComponentType<any> = createVirtualizedListMock(React),
): React.ComponentClass<any> {
  const View = hosts(React).hostComponent("View");

  return class FlatList extends React.PureComponent<any> {
    static displayName = "FlatList";

    #list: any = null;

    constructor(props: any) {
      super(props);
      this.#checkProps();
    }

    scrollToEnd = vi.fn((params?: object) => this.#list?.scrollToEnd(params));
    scrollToIndex = vi.fn((params: object) => this.#list?.scrollToIndex(params));
    scrollToItem = vi.fn((params: object) => this.#list?.scrollToItem(params));
    scrollToOffset = vi.fn((params: object) => this.#list?.scrollToOffset(params));
    recordInteraction = vi.fn(() => this.#list?.recordInteraction());
    flashScrollIndicators = vi.fn(() => this.#list?.flashScrollIndicators());
    getScrollResponder = vi.fn(() => this.#list?.getScrollResponder());
    getNativeScrollRef = vi.fn(() => this.#list?.getScrollRef());
    getScrollableNode = vi.fn(() => this.#list?.getScrollableNode());
    setNativeProps = vi.fn((props: object) => this.#list?.setNativeProps(props));

    componentDidUpdate(prevProps: any) {
      invariant(
        prevProps.numColumns === this.props.numColumns,
        "Changing numColumns on the fly is not supported. Change the key prop on FlatList when changing the number of columns to force a fresh render of the component.",
      );
      invariant(
        (prevProps.onViewableItemsChanged == null) === (this.props.onViewableItemsChanged == null),
        "Changing onViewableItemsChanged nullability on the fly is not supported",
      );
      this.#checkProps();
    }

    get #columns(): number {
      return this.props.numColumns ?? 1;
    }

    #checkProps() {
      const { getItem, getItemCount, horizontal, columnWrapperStyle } = this.props;
      invariant(!getItem && !getItemCount, "FlatList does not support custom data formats.");
      if (this.#columns > 1) invariant(!horizontal, "numColumns does not support horizontal.");
      else
        invariant(!columnWrapperStyle, "columnWrapperStyle not supported for single column lists");
      invariant(
        !(this.props.onViewableItemsChanged && this.props.viewabilityConfigCallbackPairs),
        "FlatList does not support setting both onViewableItemsChanged and viewabilityConfigCallbackPairs.",
      );
    }

    /** One item, or with columns the row of items at `index`. */
    #getItem = (data: any, index: number) => {
      const columns = this.#columns;
      if (columns === 1) return data[index];
      const start = index * columns;
      const length = Math.min(columns, data.length - start);
      return Array.from({ length }, (_, column) => data[start + column]);
    };

    #getItemCount = (data: any) => (isArrayLike(data) ? Math.ceil(data.length / this.#columns) : 0);

    #keyExtractor = (item: any, index: number): string => {
      const columns = this.#columns;
      const extract = this.props.keyExtractor ?? defaultKeyExtractor;
      if (columns === 1) return extract(item, index);
      return item.map((it: any, column: number) => extract(it, index * columns + column)).join(":");
    };

    #renderer(): object {
      const { ListItemComponent, renderItem, columnWrapperStyle } = this.props;
      const columns = this.#columns;
      const renderOne = (info: any) =>
        ListItemComponent
          ? React.createElement(ListItemComponent, info)
          : renderItem
            ? renderItem(info)
            : null;
      const render = (info: any) => {
        if (columns === 1) return renderOne(info);
        const row = { flexDirection: "row" };
        return React.createElement(
          View,
          { style: columnWrapperStyle ? [row, columnWrapperStyle] : row },
          info.item.map((item: any, column: number) => {
            const index = info.index * columns + column;
            return React.createElement(
              React.Fragment,
              { key: column },
              renderOne({ item, index, separators: info.separators }),
            );
          }),
        );
      };
      return ListItemComponent ? { ListItemComponent: render } : { renderItem: render };
    }

    #memoized: { inputs: unknown[]; renderer: object } | undefined;

    /** With `strictMode`, items re-render only when what renders them has changed. */
    #strictRenderer(): object {
      const { ListItemComponent, renderItem, columnWrapperStyle, extraData } = this.props;
      const inputs = [ListItemComponent, renderItem, columnWrapperStyle, this.#columns, extraData];
      if (!this.#memoized || inputs.some((input, i) => input !== this.#memoized!.inputs[i]))
        this.#memoized = { inputs, renderer: this.#renderer() };
      return this.#memoized.renderer;
    }

    render() {
      const { numColumns: _, columnWrapperStyle: __, strictMode, ...rest } = this.props;
      return React.createElement(VirtualizedList, {
        ...rest,
        getItem: this.#getItem,
        getItemCount: this.#getItemCount,
        keyExtractor: this.#keyExtractor,
        ref: (list: any) => void (this.#list = list),
        ...(strictMode ? this.#strictRenderer() : this.#renderer()),
      });
    }
  };
}
