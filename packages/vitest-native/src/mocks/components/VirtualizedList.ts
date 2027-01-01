import type React from "react";
import { vi } from "vitest";
import { hosts } from "../host-classes.js";
import { invariant } from "../invariant.js";
import { createRefreshControlMock } from "./RefreshControl.js";
import { createScrollViewMock } from "./ScrollView.js";

type ReactModule = typeof React;

/** The components a list renders through: the app's own, so a test finds them by type. */
export interface ListParts {
  ScrollView: React.ComponentType<any>;
  RefreshControl: React.ComponentType<any>;
  getOS: () => string;
}

/** An item's key when the list has no `keyExtractor`: its `key`, its `id`, its index. */
export function defaultKeyExtractor(item: any, index: number): string {
  if (typeof item === "object" && item?.key != null) return item.key;
  if (typeof item === "object" && item?.id != null) return item.id;
  return String(index);
}

/** A list's header, footer, empty state or separator: an element as it is, or a component. */
export function renderPart(React: ReactModule, part: any, props?: object): React.ReactElement {
  return React.isValidElement(part) ? part : React.createElement(part, props);
}

/** One style with the one a list adds to invert itself, or the style alone. */
const withInversion = (inversion: object | null, style: unknown) =>
  inversion && style ? [inversion, style] : (inversion ?? style);

const noop = () => {};

/**
 * React Native's `VirtualizedList`, which `FlatList` and `SectionList` are built on here as
 * they are there, so the three cannot come to differ.
 *
 * It renders every item at once. React Native renders ten, then more as it learns from
 * layout what is on screen, and nothing is laid out in a test.
 */
export function createVirtualizedListMock(
  React: ReactModule,
  {
    ScrollView = createScrollViewMock(React),
    RefreshControl = createRefreshControlMock(React),
    getOS = () => "ios",
  }: Partial<ListParts> = {},
): React.ComponentClass<any> {
  const View = hosts(React).hostComponent("View");
  const ListContext = React.createContext<{ horizontal: boolean } | null>(null);

  class CellRenderer extends React.PureComponent<any, any> {
    state = { separatorProps: { highlighted: false, leadingItem: this.props.item } };

    static getDerivedStateFromProps({ item }: any, { separatorProps }: any) {
      if (item === separatorProps.leadingItem) return null;
      return { separatorProps: { ...separatorProps, leadingItem: item } };
    }

    separators = {
      highlight: () => this.updateSeparators({ highlighted: true }),
      unhighlight: () => this.updateSeparators({ highlighted: false }),
      updateProps: (select: "leading" | "trailing", newProps: object) => {
        const { cellKey, prevCellKey, onUpdateSeparators } = this.props;
        onUpdateSeparators([select === "leading" ? prevCellKey : cellKey], newProps);
      },
    };

    updateSeparators(newProps: object) {
      const { cellKey, prevCellKey, onUpdateSeparators } = this.props;
      onUpdateSeparators([cellKey, prevCellKey], newProps);
    }

    updateSeparatorProps(newProps: object) {
      this.setState(({ separatorProps }: any) => ({
        separatorProps: { ...separatorProps, ...newProps },
      }));
    }

    renderItem() {
      const { ListItemComponent, renderItem, item, index } = this.props;
      const info = { item, index, separators: this.separators };
      if (renderItem && ListItemComponent)
        console.warn(
          "VirtualizedList: Both ListItemComponent and renderItem props are present. ListItemComponent will take precedence over renderItem.",
        );
      if (ListItemComponent) return React.createElement(ListItemComponent, info);
      invariant(
        renderItem,
        "VirtualizedList: Either ListItemComponent or renderItem props are required but none were found.",
      );
      return renderItem(info);
    }

    render() {
      const { CellRendererComponent, ItemSeparatorComponent, horizontal, inversion } = this.props;
      const { cellKey, index, item } = this.props;
      const direction = inversion
        ? { flexDirection: horizontal ? "row-reverse" : "column-reverse" }
        : horizontal && { flexDirection: "row" };
      const cell = {
        ...(direction ? { style: withInversion(inversion, direction) } : null),
        // React Native measures each cell, so a layout event sent to an item stops here.
        onLayout: noop,
      };
      return React.createElement<any>(
        CellRendererComponent ?? View,
        CellRendererComponent ? { ...cell, cellKey, index, item } : cell,
        this.renderItem(),
        ItemSeparatorComponent &&
          renderPart(React, ItemSeparatorComponent, this.state.separatorProps),
      );
    }
  }

  return class VirtualizedList extends React.PureComponent<any> {
    static displayName = "VirtualizedList";
    static contextType = ListContext;
    declare context: { horizontal: boolean } | null;

    #scrollRef: any = null;
    #cells = new Map<string, CellRenderer | null>();
    #contentLength: number | undefined;
    #visibleLength = 0;
    #offset = 0;
    #sentEndFor = 0;
    #sentStartFor = 0;

    scrollToEnd = vi.fn((params?: { animated?: boolean }) => {
      if (this.#count() === 0) return;
      const end = Math.max(0, (this.#contentLength ?? 0) - this.#visibleLength);
      this.scrollToOffset({ animated: params ? params.animated : true, offset: end });
    });

    /**
     * An index outside the list throws, as in React Native. React Native also needs
     * `getItemLayout` or `onScrollToIndexFailed` for an item it has not measured; every
     * item is rendered here, so each counts as measured.
     */
    scrollToIndex = vi.fn((params: any) => {
      const { animated, index, viewOffset = 0, viewPosition = 0 } = params;
      const { data, getItemLayout } = this.props;
      const count = this.#count();
      invariant(
        index >= 0,
        `scrollToIndex out of range: requested index ${index} but minimum is 0`,
      );
      invariant(count >= 1, `scrollToIndex out of range: item length ${count} but minimum is 1`);
      invariant(
        index < count,
        `scrollToIndex out of range: requested index ${index} is out of 0 to ${count - 1}`,
      );
      const { length, offset } = getItemLayout?.(data, Math.floor(index)) ?? {
        length: 0,
        offset: 0,
      };
      const aligned = Math.max(0, offset - viewPosition * (this.#visibleLength - length));
      this.scrollToOffset({ animated, offset: aligned - viewOffset });
    });

    scrollToItem = vi.fn((params: any) => {
      const { data, getItem } = this.props;
      for (let index = 0; index < this.#count(); index++)
        if (getItem(data, index) === params.item) {
          this.scrollToIndex({ ...params, index });
          return;
        }
    });

    scrollToOffset = vi.fn(({ animated, offset }: { animated?: boolean; offset: number }) => {
      this.#scrollRef?.scrollTo?.({ animated, [this.props.horizontal ? "x" : "y"]: offset });
    });

    recordInteraction = vi.fn();
    flashScrollIndicators = vi.fn(() => this.#scrollRef?.flashScrollIndicators?.());
    getScrollResponder = vi.fn(() => this.#scrollRef?.getScrollResponder?.());
    getScrollableNode = vi.fn(() => this.#scrollRef?.getScrollableNode?.());
    getScrollRef = vi.fn(() => this.#scrollRef);
    setNativeProps = vi.fn((props: object) => this.#scrollRef?.setNativeProps?.(props));
    /** Whether items are still to be rendered: never, here. */
    hasMore = vi.fn(() => false);

    #count(): number {
      return this.props.getItemCount(this.props.data);
    }

    #isNested(): boolean {
      return !!this.context && this.context.horizontal === !!this.props.horizontal;
    }

    #along = ({ width, height }: { width: number; height: number }) =>
      this.props.horizontal ? width : height;

    #onUpdateSeparators = (keys: (string | undefined)[], newProps: object) =>
      keys.forEach((key) => key != null && this.#cells.get(key)?.updateSeparatorProps(newProps));

    #onContentSizeChange = (width: number, height: number) => {
      this.#contentLength = this.#along({ width, height });
      this.props.onContentSizeChange?.(width, height);
      this.#reachEdges();
    };

    #onLayout = (event: any) => {
      if (!this.#isNested()) this.#visibleLength = this.#along(event.nativeEvent.layout);
      this.props.onLayout?.(event);
      this.#reachEdges();
    };

    #onScroll = (event: any) => {
      this.props.onScroll?.(event);
      const { contentOffset, layoutMeasurement } = event?.nativeEvent ?? {};
      // A test may send less than a device does; what is missing stays as it was.
      if (layoutMeasurement) this.#visibleLength = this.#along(layoutMeasurement);
      if (contentOffset)
        this.#offset = (this.props.horizontal ? contentOffset.x : contentOffset.y) ?? 0;
      this.#reachEdges();
    };

    /** Calls `onEndReached` and `onStartReached`, once for each length the content has. */
    #reachEdges() {
      const contentLength = this.#contentLength;
      const visibleLength = this.#visibleLength;
      const offset = this.#offset;
      if (!contentLength || visibleLength === 0) return;
      const { onEndReached, onEndReachedThreshold } = this.props;
      const { onStartReached, onStartReachedThreshold } = this.props;
      // Closer than this counts as at the edge, and is the threshold when none is given.
      const round = (distance: number) => (distance < 0.001 ? 0 : distance);
      const within = (distance: number, threshold?: number | null) =>
        distance <= (threshold != null ? threshold * visibleLength : 2);
      const distanceFromStart = round(offset);
      const distanceFromEnd = round(contentLength - visibleLength - offset);

      if (!within(distanceFromEnd, onEndReachedThreshold)) this.#sentEndFor = 0;
      else if (onEndReached && this.#sentEndFor !== contentLength) {
        this.#sentEndFor = contentLength;
        onEndReached({ distanceFromEnd });
      }
      if (!within(distanceFromStart, onStartReachedThreshold)) this.#sentStartFor = 0;
      else if (onStartReached && this.#sentStartFor !== contentLength) {
        this.#sentStartFor = contentLength;
        onStartReached({ distanceFromStart });
      }
    }

    #renderCells(inversion: object | null): React.ReactNode[] {
      const { data, getItem, keyExtractor = defaultKeyExtractor, horizontal } = this.props;
      const { ListHeaderComponent, ListFooterComponent, ListEmptyComponent } = this.props;
      const edge = (key: string, part: any, style: unknown) =>
        React.createElement(
          View,
          { key, onLayout: noop, style: withInversion(inversion, style) },
          renderPart(React, part),
        );
      const cells: React.ReactNode[] = [];
      if (ListHeaderComponent)
        cells.push(edge("$header", ListHeaderComponent, this.props.ListHeaderComponentStyle));

      const count = this.#count();
      if (count === 0 && ListEmptyComponent) {
        const empty = renderPart(React, ListEmptyComponent) as React.ReactElement<any>;
        cells.push(
          React.cloneElement(empty, {
            key: "$empty",
            ...(inversion && empty.type !== React.Fragment
              ? { style: withInversion(inversion, empty.props.style) }
              : null),
          }),
        );
      }

      let prevCellKey: string | undefined;
      for (let index = 0; index < count; index++) {
        const item = getItem(data, index);
        const key = keyExtractor(item, index);
        cells.push(
          React.createElement(CellRenderer, {
            key,
            ref: (cell: CellRenderer | null) => void this.#cells.set(key, cell),
            cellKey: key,
            prevCellKey,
            item,
            index,
            horizontal,
            inversion,
            renderItem: this.props.renderItem,
            ListItemComponent: this.props.ListItemComponent,
            CellRendererComponent: this.props.CellRendererComponent,
            ItemSeparatorComponent:
              index < count - 1 ? this.props.ItemSeparatorComponent : undefined,
            onUpdateSeparators: this.#onUpdateSeparators,
          } as any),
        );
        prevCellKey = key;
      }
      if (ListFooterComponent)
        cells.push(edge("$footer", ListFooterComponent, this.props.ListFooterComponentStyle));
      return cells;
    }

    #renderScrollComponent = (props: any): React.ReactElement => {
      if (this.#isNested()) {
        const { onContentSizeChange: _unused, ...rest } = props;
        return React.createElement(View, rest);
      }
      const { onRefresh, refreshing, progressViewOffset } = props;
      if (!onRefresh) return React.createElement(ScrollView, props);
      invariant(
        typeof refreshing === "boolean",
        `\`refreshing\` prop must be set as a boolean in order to use \`onRefresh\`, but got \`${JSON.stringify(refreshing ?? "undefined")}\``,
      );
      return React.createElement(ScrollView, {
        ...props,
        refreshControl:
          props.refreshControl ??
          React.createElement(RefreshControl, { refreshing, onRefresh, progressViewOffset }),
      });
    };

    render() {
      const { horizontal, inverted, style } = this.props;
      const flip = getOS() === "android" ? "scale" : horizontal ? "scaleX" : "scaleY";
      const inversion = inverted ? { transform: [{ [flip]: -1 }] } : null;
      const scrollProps = {
        ...this.props,
        onContentSizeChange: this.#onContentSizeChange,
        onLayout: this.#onLayout,
        onScroll: this.#onScroll,
        ...(inversion ? { style: withInversion(inversion, style) } : null),
      };
      const render = this.props.renderScrollComponent ?? this.#renderScrollComponent;
      return React.createElement(
        ListContext.Provider,
        { value: { horizontal: !!horizontal } },
        React.cloneElement(
          render(scrollProps),
          { ref: (ref: any) => void (this.#scrollRef = ref) },
          this.#renderCells(inversion),
        ),
      );
    }
  };
}
