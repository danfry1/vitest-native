import type React from "react";
import { vi } from "vitest";
import { invariant } from "../invariant.js";
import { createVirtualizedListMock, defaultKeyExtractor, renderPart } from "./VirtualizedList.js";

/** What one row of the underlying list stands for. */
interface Row {
  key: string;
  section: any;
  kind: "header" | "item" | "footer";
  /** The item, or for a header or footer the section, as `keyExtractor`s see it. */
  value: any;
  index: number;
  leadingItem?: any;
  leadingSection?: any;
  trailingItem?: any;
  trailingSection?: any;
}

/** Every section as its header, its items and its footer. */
function toRows({ sections, keyExtractor, getItem, getItemCount }: any): Row[] {
  return [...sections].flatMap((section: any, i: number) => {
    const key = section.key || String(i);
    const extract = section.keyExtractor || keyExtractor || defaultKeyExtractor;
    const around = { section, leadingSection: sections[i - 1], trailingSection: sections[i + 1] };
    const edge = (kind: "header" | "footer"): Row => ({
      ...around,
      key: `${key}:${kind}`,
      kind,
      value: section,
      index: -1,
    });
    const at = (index: number) => getItem(section.data, index);
    const items = Array.from({ length: getItemCount(section.data) }, (_, index): Row => ({
      ...around,
      key: `${key}:${extract(at(index), index)}`,
      kind: "item",
      value: at(index),
      index,
      leadingItem: at(index - 1),
      trailingItem: at(index + 1),
    }));
    return [edge("header"), ...items, edge("footer")];
  });
}

/**
 * `VirtualizedSectionList`: a `VirtualizedList` whose rows are each section's header, items and
 * footer. Separators belong to an item here, not to the list, because a section may have
 * its own and `SectionSeparatorComponent` goes on both sides of a section's items.
 *
 * `countsFromHeader`: before React Native 0.89, `scrollToLocation`'s `itemIndex` 0 was the
 * section's header and 1 its first item.
 */
export function createVirtualizedSectionListMock(
  React: typeof import("react"),
  VirtualizedList: React.ComponentType<any> = createVirtualizedListMock(React),
  countsFromHeader = false,
): React.ComponentClass<any> {
  class ItemWithSeparators extends React.Component<any, any> {
    constructor(props: any) {
      super(props);
      const { row } = props;
      const { section, leadingSection, trailingSection } = row;
      const around = { leadingSection, section, trailingSection };
      this.state = {
        leading: { ...around, leadingItem: row.leadingItem, trailingItem: row.value },
        leadingHighlighted: false,
        trailing: { ...around, leadingItem: row.value, trailingItem: row.trailingItem },
        trailingHighlighted: false,
      };
    }

    componentDidMount() {
      this.props.items.set(this.props.row.key, this);
    }

    componentWillUnmount() {
      this.props.items.delete(this.props.row.key);
    }

    /** The item before, whose trailing separator is the one above this item. */
    #previous(): any {
      return this.props.items.get(this.props.previousKey);
    }

    #highlight(highlighted: boolean) {
      this.setState({ leadingHighlighted: highlighted, trailingHighlighted: highlighted });
      this.#previous()?.setState({ trailingHighlighted: highlighted });
    }

    #separators = {
      highlight: () => this.#highlight(true),
      unhighlight: () => this.#highlight(false),
      updateProps: (select: "leading" | "trailing", newProps: object) => {
        const leading = { ...this.state.leading, ...newProps };
        if (select === "trailing") {
          if (this.props.Trailing)
            this.setState({ trailing: { ...this.state.trailing, ...newProps } });
        } else if (this.props.Leading) this.setState({ leading });
        else this.#previous()?.setState({ trailing: leading });
      },
    };

    render() {
      const { row, renderItem, Leading, Trailing, inverted } = this.props;
      const { leading, leadingHighlighted, trailing, trailingHighlighted } = this.state;
      const before =
        Leading && renderPart(React, Leading, { highlighted: leadingHighlighted, ...leading });
      const after =
        Trailing && renderPart(React, Trailing, { highlighted: trailingHighlighted, ...trailing });
      return React.createElement(
        React.Fragment,
        null,
        inverted ? after : before,
        renderItem({
          item: row.value,
          index: row.index,
          section: row.section,
          separators: this.#separators,
        }),
        inverted ? before : after,
      );
    }
  }

  return class VirtualizedSectionList extends React.PureComponent<any> {
    static displayName = "VirtualizedSectionList";

    #list: any = null;
    #items = new Map<string, ItemWithSeparators>();

    scrollToLocation = vi.fn((params: any) => {
      const { sections, getItemCount, getItemLayout, stickySectionHeadersEnabled } = this.props;
      const header = sections
        .slice(0, params.sectionIndex)
        .reduce((total: number, { data }: any) => total + getItemCount(data) + 2, 0);
      const index = header + params.itemIndex + (countsFromHeader ? 0 : 1);
      // A sticky header would cover the item, so the list stops short by its length.
      const covers = stickySectionHeadersEnabled && (!countsFromHeader || params.itemIndex > 0);
      const covered = covers ? (getItemLayout?.(sections, header)?.length ?? 0) : 0;
      this.#list?.scrollToIndex({
        ...params,
        viewOffset: (params.viewOffset || 0) + covered,
        index,
      });
    });
    getListRef = vi.fn(() => this.#list);

    #renderRow(rows: Row[], index: number): React.ReactNode {
      const row = rows[index];
      const { section } = row;
      if (row.kind === "header") return this.props.renderSectionHeader?.({ section }) ?? null;
      if (row.kind === "footer") return this.props.renderSectionFooter?.({ section }) ?? null;
      const renderItem = section.renderItem || this.props.renderItem;
      invariant(renderItem, "no renderItem!");
      const { SectionSeparatorComponent } = this.props;
      const isLast = rows[index + 1].kind === "footer";
      return React.createElement(ItemWithSeparators, {
        row,
        renderItem,
        items: this.#items,
        previousKey: rows[index - 1]?.key,
        inverted: !!this.props.inverted,
        Leading: row.index === 0 ? SectionSeparatorComponent : undefined,
        Trailing: isLast
          ? SectionSeparatorComponent
          : section.ItemSeparatorComponent || this.props.ItemSeparatorComponent,
      });
    }

    render() {
      const {
        ItemSeparatorComponent: _,
        SectionSeparatorComponent: __,
        renderSectionHeader: ___,
        renderSectionFooter: ____,
        stickySectionHeadersEnabled,
        sections,
        ...rest
      } = this.props;
      const rows = toRows(this.props);
      const offset = this.props.ListHeaderComponent ? 1 : 0;
      return React.createElement(VirtualizedList, {
        ...rest,
        data: sections,
        getItem: (_sections: any, index: number) => rows[index].value,
        getItemCount: () => rows.length,
        keyExtractor: (_item: any, index: number) => rows[index].key,
        renderItem: ({ index }: { index: number }) => this.#renderRow(rows, index),
        stickyHeaderIndices: stickySectionHeadersEnabled
          ? rows.flatMap((row, index) => (row.kind === "header" ? [index + offset] : []))
          : undefined,
        ref: (list: any) => void (this.#list = list),
      });
    }
  };
}

/** `SectionList`: a `VirtualizedSectionList` of arrays, with sticky headers on iOS. */
export function createSectionListMock(
  React: typeof import("react"),
  VirtualizedSectionList: React.ComponentType<any> = createVirtualizedSectionListMock(React),
  getOS: () => string = () => "ios",
): React.ComponentClass<any> {
  return class SectionList extends React.PureComponent<any> {
    static displayName = "SectionList";

    #sections: any = null;
    #list = () => this.#sections?.getListRef();

    scrollToLocation = vi.fn((params: any) => this.#sections?.scrollToLocation(params));
    recordInteraction = vi.fn(() => this.#list()?.recordInteraction());
    flashScrollIndicators = vi.fn(() => this.#list()?.flashScrollIndicators());
    getScrollResponder = vi.fn(() => this.#list()?.getScrollResponder());
    getScrollableNode = vi.fn(() => this.#list()?.getScrollableNode());
    setNativeProps = vi.fn((props: object) => this.#list()?.setNativeProps(props));

    render() {
      return React.createElement(VirtualizedSectionList, {
        ...this.props,
        stickySectionHeadersEnabled: this.props.stickySectionHeadersEnabled ?? getOS() === "ios",
        getItemCount: (items: any[]) => items.length,
        getItem: (items: any[], index: number) => items[index],
        ref: (sections: any) => void (this.#sections = sections),
      });
    }
  };
}
