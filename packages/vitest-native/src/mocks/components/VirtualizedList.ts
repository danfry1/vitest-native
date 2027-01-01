import type React from "react";
import { vi } from "vitest";
import { hosts } from "../host-classes.js";
import { invariant } from "../invariant.js";
import { listContext, type OuterList, type ScrollEventName } from "../list-context.js";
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

const scrollEvents: ScrollEventName[] = [
  "onScroll",
  "onScrollBeginDrag",
  "onScrollEndDrag",
  "onMomentumScrollBegin",
  "onMomentumScrollEnd",
];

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
    getOS = () => "ios",
    ScrollView = createScrollViewMock(React, getOS),
    RefreshControl = createRefreshControlMock(React, getOS),
  }: Partial<ListParts> = {},
): React.ComponentClass<any> {
  const View = hosts(React).hostComponent("View");
  const ListContext = listContext(React);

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
    declare context: OuterList | null;

    #scrollRef: any = null;
    #cells = new Map<string, CellRenderer | null>();
    #contentLength: number | undefined;
    #visibleLength = 0;
    #footerLength = 0;
    #offset = 0;
    #sentEndFor = 0;
    #sentStartFor = 0;
    /** From mount to the first scroll event, when the list starts at `initialScrollIndex`. */
    #startsScrolled = this.props.initialScrollIndex > 0;
    #hasScrolledToStart = false;
    #asOuter: OuterList = { horizontal: !!this.props.horizontal, inner: new Set() };

    componentDidMount() {
      this.#joinOuter();
    }

    componentDidUpdate() {
      this.#joinOuter();
    }

    /** Either list may have turned since, and only lists of one direction scroll together. */
    #joinOuter() {
      if (this.#isNested()) this.context!.inner.add(this.#onScrollEvent);
      else this.context?.inner.delete(this.#onScrollEvent);
    }

    componentWillUnmount() {
      this.context?.inner.delete(this.#onScrollEvent);
    }

    scrollToEnd = vi.fn((params?: { animated?: boolean }) => {
      if (this.#count() === 0) return;
      const last = this.#layoutOf(this.#count() - 1);
      const length = last
        ? last.offset + last.length + this.#footerLength
        : (this.#contentLength ?? 0);
      const end = Math.max(0, length - this.#visibleLength);
      this.scrollToOffset({ animated: params ? params.animated : true, offset: end });
    });

    /**
     * An index outside the list throws, as in React Native. React Native also needs
     * `getItemLayout` or `onScrollToIndexFailed` for an item it has not measured; every
     * item is rendered here, so each counts as measured.
     */
    scrollToIndex = vi.fn((params: any) => {
      const { animated, index, viewOffset = 0, viewPosition = 0 } = params;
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
      const { length, offset } = this.#layoutOf(Math.floor(index)) ?? { length: 0, offset: 0 };
      // An index may have a fraction: 1.5 is halfway down the second item.
      const start = offset + (index % 1) * length;
      const aligned = Math.max(0, start - viewPosition * (this.#visibleLength - length));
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

    #layoutOf(index: number): { length: number; offset: number } | undefined {
      return this.props.getItemLayout?.(this.props.data, index);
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
      if (width > 0 && height > 0) this.#scrollToStart();
      this.props.onContentSizeChange?.(width, height);
      this.#reachEdges();
    };

    #onLayout = (event: any) => {
      if (!this.#isNested()) this.#visibleLength = this.#along(event.nativeEvent.layout);
      this.props.onLayout?.(event);
      this.#reachEdges();
    };

    /** Scrolls to `initialScrollIndex`, once, when the content has a size. */
    #scrollToStart() {
      const { initialScrollIndex, contentOffset } = this.props;
      if (!(initialScrollIndex > 0) || this.#hasScrolledToStart) return;
      this.#hasScrolledToStart = true;
      if (contentOffset != null) return;
      if (initialScrollIndex < this.#count())
        this.scrollToIndex({ animated: false, index: initialScrollIndex });
      else this.scrollToEnd({ animated: false });
    }

    /** A scroll event reaches the lists inside that scroll with this one, then this one. */
    #onScrollEvent = (name: ScrollEventName, event: any) => {
      this.#asOuter.inner.forEach((onScrollEvent) => onScrollEvent(name, event));
      this.props[name]?.(event);
      // Where a nested list is inside the outer one is not known without layout.
      if (name === "onScroll" && !this.#isNested()) this.#onScrolled(event);
    };

    #scrollHandlers = Object.fromEntries(
      scrollEvents.map((name) => [name, (event: unknown) => this.#onScrollEvent(name, event)]),
    );

    #onScrolled(event: any) {
      this.#startsScrolled = false;
      const { contentOffset, layoutMeasurement } = event?.nativeEvent ?? {};
      // A test may send less than a device does; what is missing stays as it was.
      if (layoutMeasurement) this.#visibleLength = this.#along(layoutMeasurement);
      if (contentOffset)
        this.#offset = (this.props.horizontal ? contentOffset.x : contentOffset.y) ?? 0;
      this.#reachEdges();
    }

    /** Calls `onEndReached` and `onStartReached`, once for each length the content has. */
    #reachEdges() {
      const contentLength = this.#contentLength;
      const visibleLength = this.#visibleLength;
      const offset = this.#offset;
      if (!contentLength || visibleLength === 0 || this.#startsScrolled) return;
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
      const { data, getItem, horizontal } = this.props;
      const keyExtractor = this.props.keyExtractor ?? defaultKeyExtractor;
      const { ListHeaderComponent, ListFooterComponent, ListEmptyComponent } = this.props;
      const edge = (key: string, part: any, style: unknown, onLayout: (event: any) => void) =>
        React.createElement(
          View,
          { key, onLayout, style: withInversion(inversion, style) },
          renderPart(React, part),
        );
      const cells: React.ReactNode[] = [];
      if (ListHeaderComponent)
        cells.push(edge("$header", ListHeaderComponent, this.props.ListHeaderComponentStyle, noop));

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
        cells.push(
          edge(
            "$footer",
            ListFooterComponent,
            this.props.ListFooterComponentStyle,
            ({ nativeEvent }) => void (this.#footerLength = this.#along(nativeEvent.layout)),
          ),
        );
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
      const { horizontal, inverted, style, windowSize } = this.props;
      invariant(
        windowSize == null || windowSize > 0,
        "VirtualizedList: The windowSize prop must be present and set to a value greater than 0.",
      );
      const { maintainVisibleContentPosition: kept, ListHeaderComponent } = this.props;
      if (this.#asOuter.horizontal !== !!horizontal)
        this.#asOuter = { ...this.#asOuter, horizontal: !!horizontal };
      const flip = getOS() === "android" ? "scale" : horizontal ? "scaleX" : "scaleY";
      const inversion = inverted ? { transform: [{ [flip]: -1 }] } : null;
      const scrollProps = {
        ...this.props,
        onContentSizeChange: this.#onContentSizeChange,
        onLayout: this.#onLayout,
        ...this.#scrollHandlers,
        scrollEventThrottle: this.props.scrollEventThrottle ?? 0.0001,
        invertStickyHeaders: this.props.invertStickyHeaders ?? inverted,
        isInvertedVirtualizedList: inverted,
        maintainVisibleContentPosition: kept && {
          ...kept,
          minIndexForVisible: kept.minIndexForVisible + (ListHeaderComponent ? 1 : 0),
        },
        ...(inversion ? { style: withInversion(inversion, style) } : null),
      };
      const render = this.props.renderScrollComponent ?? this.#renderScrollComponent;
      return React.createElement(
        ListContext.Provider,
        { value: this.#asOuter },
        React.cloneElement(
          render(scrollProps),
          { ref: (ref: any) => void (this.#scrollRef = ref) },
          this.#renderCells(inversion),
        ),
      );
    }
  };
}
