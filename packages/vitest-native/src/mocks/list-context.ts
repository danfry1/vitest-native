import type React from "react";

type ReactModule = typeof React;

export type ScrollEventName =
  | "onScroll"
  | "onScrollBeginDrag"
  | "onScrollEndDrag"
  | "onMomentumScrollBegin"
  | "onMomentumScrollEnd";

/** What a list offers the lists inside it. */
export interface OuterList {
  horizontal: boolean;
  /** The lists inside that scroll with this one, each called with its scroll events. */
  inner: Set<(name: ScrollEventName, event: unknown) => void>;
}

const byReact = new WeakMap<ReactModule, React.Context<OuterList | null>>();

/**
 * The list around a component, or null outside one. One context per React, so that lists
 * made apart (React Native's and a preset's) see each other, and `Modal` can end it.
 */
export function listContext(React: ReactModule): React.Context<OuterList | null> {
  let context = byReact.get(React);
  if (!context) {
    context = React.createContext<OuterList | null>(null);
    byReact.set(React, context);
  }
  return context;
}
