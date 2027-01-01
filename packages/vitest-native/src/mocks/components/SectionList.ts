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
function toRows(sections: any[], keyExtractor: any): Row[] {
  return sections.flatMap((section, i) => {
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
    const items = Array.from({ length: section.data.length }, (_, index): Row => ({
      ...around,
      key: `${key}:${extract(section.data[index], index)}`,
      kind: "item",
      value: section.data[index],
      index,
      leadingItem: section.data[index - 1],
      trailingItem: section.data[index + 1],
    }));
    return [edge("header"), ...items, edge("footer")];
  });
}

/**
 * `SectionList`: a `VirtualizedList` whose rows are each section's header, items and
 * footer. Separators belong to an item here, not to the list, because a section may have
 * its own and `SectionSeparatorComponent` goes on both sides of a section's items.
 */
export function createSectionListMock(
  React: typeof import("react"),
  VirtualizedList: React.ComponentType<any> = createVirtualizedListMock(React),
  getOS: () => string = () => "ios",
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

  return class SectionList extends React.PureComponent<any> {
    static displayName = "SectionList";

    #list: any = null;
    #items = new Map<string, ItemWithSeparators>();

    scrollToLocation = vi.fn((params: any) => {
      const before = this.props.sections.slice(0, params.sectionIndex);
      const index = before.reduce(
        (total: number, { data }: any) => total + data.length + 2,
        params.itemIndex + 1,
      );
      this.#list?.scrollToIndex({ ...params, index });
    });
    recordInteraction = vi.fn(() => this.#list?.recordInteraction());
    flashScrollIndicators = vi.fn(() => this.#list?.flashScrollIndicators());
    getScrollResponder = vi.fn(() => this.#list?.getScrollResponder());
    getScrollableNode = vi.fn(() => this.#list?.getScrollableNode());
    setNativeProps = vi.fn((props: object) => this.#list?.setNativeProps(props));

    #renderRow(rows: Row[], index: number): React.ReactNode {
      const row = rows[index];
      const { section } = row;
      if (row.kind === "header") return this.props.renderSectionHeader?.({ section }) ?? null;
      if (row.kind === "footer") return this.props.renderSectionFooter?.({ section }) ?? null;
      const renderItem = section.renderItem || this.props.renderItem;
      invariant(renderItem, "no renderItem!");
      const { SectionSeparatorComponent } = this.props;
      const isLast = row.index === section.data.length - 1;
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
        keyExtractor,
        sections,
        ...rest
      } = this.props;
      const rows = toRows(sections ?? [], keyExtractor);
      const sticky = this.props.stickySectionHeadersEnabled ?? getOS() === "ios";
      const offset = this.props.ListHeaderComponent ? 1 : 0;
      return React.createElement(VirtualizedList, {
        ...rest,
        data: sections,
        getItem: (_sections: any, index: number) => rows[index].value,
        getItemCount: () => rows.length,
        keyExtractor: (_item: any, index: number) => rows[index].key,
        renderItem: ({ index }: { index: number }) => this.#renderRow(rows, index),
        stickyHeaderIndices: sticky
          ? rows.flatMap((row, index) => (row.kind === "header" ? [index + offset] : []))
          : undefined,
        ref: (list: any) => void (this.#list = list),
      });
    }
  };
}
