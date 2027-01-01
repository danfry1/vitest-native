import React from "react";
import { hostComponent } from "../host.js";
import { vi } from "vitest";
import { mockFn } from "../mock-fn.js";

type Extrapolate = "extend" | "clamp" | "identity";

const IDENTITY_EASING = (t: number) => t;

// RN's single-segment interpolate (Libraries/Animated/nodes/AnimatedInterpolation.js),
// including -Infinity / Infinity range handling.
function interpolateSegment(
  input: number,
  inputMin: number,
  inputMax: number,
  outputMin: number,
  outputMax: number,
  easing: (t: number) => number,
  extrapolateLeft: Extrapolate,
  extrapolateRight: Extrapolate,
): number {
  let result = input;

  if (result < inputMin) {
    if (extrapolateLeft === "identity") return result;
    else if (extrapolateLeft === "clamp") result = inputMin;
  }
  if (result > inputMax) {
    if (extrapolateRight === "identity") return result;
    else if (extrapolateRight === "clamp") result = inputMax;
  }

  if (outputMin === outputMax) return outputMin;
  if (inputMin === inputMax) return input <= inputMin ? outputMin : outputMax;

  // Input range (handles infinite bounds).
  if (inputMin === -Infinity) result = -result;
  else if (inputMax === Infinity) result = result - inputMin;
  else result = (result - inputMin) / (inputMax - inputMin);

  result = easing(result);

  // Output range (handles infinite bounds).
  if (outputMin === -Infinity) result = -result;
  else if (outputMax === Infinity) result = result + outputMin;
  else result = result * (outputMax - outputMin) + outputMin;

  return result;
}

// Pick the segment index for `input` (mirrors RN's findRange).
function findRangeIndex(input: number, inputRange: number[]): number {
  let i;
  for (i = 1; i < inputRange.length - 1; ++i) {
    if (inputRange[i] >= input) break;
  }
  return i - 1;
}

// Multi-segment numeric interpolation built on RN's single-segment primitive.
function interpolateNumeric(
  value: number,
  inputRange: number[],
  outputRange: number[],
  extrapolate: Extrapolate,
  extrapolateLeft: Extrapolate | undefined,
  extrapolateRight: Extrapolate | undefined,
  easing: (t: number) => number,
): number {
  const i = findRangeIndex(value, inputRange);
  return interpolateSegment(
    value,
    inputRange[i],
    inputRange[i + 1],
    outputRange[i],
    outputRange[i + 1],
    easing,
    extrapolateLeft ?? extrapolate,
    extrapolateRight ?? extrapolate,
  );
}

// Named colors used by RN's tests (RGBA components, alpha 0..1).
const NAMED_COLORS: Record<string, [number, number, number, number]> = {
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1],
  white: [255, 255, 255, 1],
  black: [0, 0, 0, 1],
  transparent: [0, 0, 0, 0],
  yellow: [255, 255, 0, 1],
  cyan: [0, 255, 255, 1],
  magenta: [255, 0, 255, 1],
  orange: [255, 165, 0, 1],
  purple: [128, 0, 128, 1],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
};

// Parse a color string to RGBA components ([r,g,b, a:0..1]) or null if not a
// recognized color (so it falls through to the numeric-suffix string path).
// Mirrors the subset of normalizeColor that RN's interpolation tests exercise.
function colorToRgba(input: string): [number, number, number, number] | null {
  const s = input.toLowerCase().trim();
  if (NAMED_COLORS[s]) return [...NAMED_COLORS[s]];
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^#([0-9a-f]{3})$/))) {
    const [r, g, b] = m[1].split("");
    return [parseInt(r + r, 16), parseInt(g + g, 16), parseInt(b + b, 16), 1];
  }
  if ((m = s.match(/^#([0-9a-f]{6})$/))) {
    const n = m[1];
    return [
      parseInt(n.slice(0, 2), 16),
      parseInt(n.slice(2, 4), 16),
      parseInt(n.slice(4, 6), 16),
      1,
    ];
  }
  if ((m = s.match(/^#([0-9a-f]{8})$/))) {
    const n = m[1];
    return [
      parseInt(n.slice(0, 2), 16),
      parseInt(n.slice(2, 4), 16),
      parseInt(n.slice(4, 6), 16),
      parseInt(n.slice(6, 8), 16) / 255,
    ];
  }
  // Strip whitespace once (linear) so the rgb()/rgba() patterns need no \s*
  // groups; overlapping \s* caused polynomial backtracking (ReDoS) on malformed
  // input like "rgb(9,9,9" followed by many spaces.
  const compact = s.replace(/\s+/g, "");
  if ((m = compact.match(/^rgb\(([\d.]+),([\d.]+),([\d.]+)\)$/))) {
    return [+m[1], +m[2], +m[3], 1];
  }
  if ((m = compact.match(/^rgba\(([\d.]+),([\d.]+),([\d.]+),([\d.]+)\)$/))) {
    return [+m[1], +m[2], +m[3], +m[4]];
  }
  return null;
}

// Matches RN's numericComponentRegex (signed decimals incl. exponent notation).
const NUMERIC_COMPONENT_RE = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

interface MappedComponents {
  isColor: boolean;
  components: Array<number | string>;
}

// Splits a string output value into a color (4 RGBA numbers) or an ordered list
// of numeric + literal-string parts (mirrors RN's mapStringToNumericComponents).
function mapStringToComponents(input: string): MappedComponents {
  const rgba = colorToRgba(input);
  if (rgba) return { isColor: true, components: rgba };

  const components: Array<number | string> = [];
  let lastMatchEnd = 0;
  let match: RegExpExecArray | null;
  NUMERIC_COMPONENT_RE.lastIndex = 0;
  while ((match = NUMERIC_COMPONENT_RE.exec(input)) != null) {
    if (match.index > lastMatchEnd) components.push(input.substring(lastMatchEnd, match.index));
    components.push(parseFloat(match[0]));
    lastMatchEnd = match.index + match[0].length;
  }
  if (components.length === 0) {
    throw new Error("outputRange must contain color or value with numeric component");
  }
  if (lastMatchEnd < input.length) components.push(input.substring(lastMatchEnd, input.length));
  return { isColor: false, components };
}

interface PreparedStringInterp {
  isColor: boolean;
  template: Array<number | string>;
  perSlotRanges: number[][];
}

// Validate + pre-parse a string output range (eager, like RN's createStringInterpolation),
// throwing the same invariants on inconsistent patterns.
function prepareStringInterpolation(outputRange: string[]): PreparedStringInterp {
  const mapped = outputRange.map(mapStringToComponents);
  const isColor = mapped[0].isColor;
  if (!mapped.every((o) => o.isColor === isColor)) {
    throw new Error(
      "All elements of output range should either be a color or a string with numeric components",
    );
  }
  const first = mapped[0].components;
  if (!mapped.every((o) => o.components.length === first.length)) {
    throw new Error("All elements of output range should have the same number of components");
  }
  if (!mapped.every((o) => o.components.every((c, i) => typeof c === "number" || c === first[i]))) {
    throw new Error("All elements of output range should have the same non-numeric components");
  }

  const numericComponents = mapped.map((o) =>
    isColor
      ? (o.components as number[])
      : (o.components.filter((c) => typeof c === "number") as number[]),
  );
  const perSlotRanges = numericComponents[0].map((_, i) => numericComponents.map((c) => c[i]));
  return { isColor, template: first, perSlotRanges };
}

// Compute the string/color result at `value` from the prepared interpolation.
function interpolateString(
  prepared: PreparedStringInterp,
  value: number,
  inputRange: number[],
  extrapolate: Extrapolate,
  extrapolateLeft: Extrapolate | undefined,
  extrapolateRight: Extrapolate | undefined,
  easing: (t: number) => number,
): string {
  const slots = prepared.perSlotRanges.map((range) =>
    interpolateNumeric(
      value,
      inputRange,
      range,
      extrapolate,
      extrapolateLeft,
      extrapolateRight,
      easing,
    ),
  );
  if (prepared.isColor) {
    // rgb channels are integers; alpha is rounded to the nearest thousandth.
    const r = slots.map((v, i) => (i < 3 ? Math.round(v) : Math.round(v * 1000) / 1000));
    return `rgba(${r[0]}, ${r[1]}, ${r[2]}, ${r[3]})`;
  }
  let i = 0;
  return prepared.template.map((c) => (typeof c === "number" ? slots[i++] : c)).join("");
}

// Validate numeric input/output ranges (mirrors RN's checkValidRanges).
function checkValidRanges(inputRange: number[], outputRange: unknown[]): void {
  if (inputRange.length === 2 && inputRange[0] === -Infinity && inputRange[1] === Infinity) {
    throw new Error("inputRange cannot be [-Infinity, Infinity]");
  }
  if (inputRange.length < 2) throw new Error("inputRange must have at least 2 elements");
  for (let i = 1; i < inputRange.length; ++i) {
    if (!(inputRange[i] >= inputRange[i - 1])) {
      throw new Error("inputRange must be monotonically non-decreasing " + String(inputRange));
    }
  }
  if (inputRange.length !== outputRange.length) {
    throw new Error(
      "inputRange (" +
        inputRange.length +
        ") and outputRange (" +
        outputRange.length +
        ") must have the same length",
    );
  }
}

// ─── Live node graph ─────────────────────────────────────────────────────────
//
// Real RN's Animated is a dependency graph: derived nodes (interpolations,
// arithmetic ops) recompute from their parents on every read, and attached
// components re-render when any node in their style changes. The mock mirrors
// that shape: every node has a live __getValue(), derived nodes attach to
// their parents while they have consumers (mirroring RN's __attach/__detach),
// and the Animated.* wrappers register as graph children of the nodes in their
// style — so a setValue()/timing().start() after render updates the rendered
// style exactly as it does on-device. USER listeners (addListener) and GRAPH
// children are separate populations: removeAllListeners() removes only the
// former, exactly like real RN.

type ListenerFn = (state: { value: any }) => void;

let _warnedGetValue = false;
function warnGetValueOnce(): void {
  if (_warnedGetValue) return;
  _warnedGetValue = true;
  console.warn(
    "[vitest-native] Animated node .getValue() is not a React Native API — real React " +
      "Native exposes only __getValue(). This call works under engine:'mock' and throws " +
      "under engine:'native'. Use __getValue() so the suite runs on both.",
  );
}

abstract class AnimatedNode {
  protected _listeners: Map<string, ListenerFn> = new Map();
  private _children: Set<() => void> = new Set();
  private _listenerIdCounter = 0;

  /** Current value of this node, computed live from its inputs. */
  abstract __getValue(): any;

  /**
   * NOT a React Native API — real React Native exposes only `__getValue()`.
   *
   * Kept because suites already use it, but it is a portability trap: the same call
   * throws under `engine: 'native'`, where React Native itself is running. Warned once
   * per process so the message is a signpost rather than noise, and recorded in
   * crosscheck/known-differences.json.
   */
  getValue() {
    warnGetValueOnce();
    return this.__getValue();
  }

  /** Matches React Native's AnimatedNode.hasListeners(). */
  hasListeners(): boolean {
    return this._listeners.size > 0;
  }

  // Derived nodes attach to their parents LAZILY — only while they have a
  // consumer (listener or child) of their own, mirroring RN's __attach/__detach
  // lifecycle. Without this, an interpolation constructed inside a render
  // function would leak one permanent parent subscription per re-render.
  // Leaf values override neither hook.
  protected _attachToParents(): void {}
  protected _detachFromParents(): void {}

  private _consumerCount(): number {
    return this._listeners.size + this._children.size;
  }

  addListener(callback: Function): string {
    const id = String(++this._listenerIdCounter);
    this._listeners.set(id, callback as ListenerFn);
    if (this._consumerCount() === 1) this._attachToParents();
    return id;
  }

  removeListener(id: string) {
    if (this._listeners.delete(id) && this._consumerCount() === 0) this._detachFromParents();
  }

  removeAllListeners() {
    // USER listeners only — graph children (views, derived nodes) stay
    // attached, exactly like real RN's removeAllListeners.
    const had = this._listeners.size > 0;
    this._listeners.clear();
    if (had && this._consumerCount() === 0) this._detachFromParents();
  }

  /** Graph edge: `fn` runs whenever this node's value may have changed. */
  __addChild(fn: () => void) {
    this._children.add(fn);
    if (this._consumerCount() === 1) this._attachToParents();
  }

  __removeChild(fn: () => void) {
    if (this._children.delete(fn) && this._consumerCount() === 0) this._detachFromParents();
  }

  /** Notify consumers with the node's CURRENT (offset-inclusive) value. */
  protected _notify() {
    if (this._listeners.size > 0) {
      const value = this.__getValue();
      this._listeners.forEach((fn) => fn({ value }));
    }
    this._children.forEach((fn) => fn());
  }

  interpolate(config: any): AnimatedNode {
    const { inputRange, outputRange } = config || {};
    if (!inputRange || !outputRange || inputRange.length < 2 || outputRange.length < 2) {
      // Lenient path for malformed configs (RN throws; tests historically
      // relied on getting a value-shaped object back).
      return new AnimatedValue(Number(this.__getValue()) || 0);
    }
    return new AnimatedInterpolation(this, config);
  }

  toJSON() {
    return this.__getValue();
  }
}

class AnimatedValue extends AnimatedNode {
  private _value: number;
  private _offset: number = 0;
  private _runningAnimation: { stop?: () => void; start?: (...args: any[]) => void } | null = null;
  // React Native's track() takes an AnimatedTracking NODE. That is a different thing
  // from `_tracking` below, which is this mock's own record of a value-follows-value
  // link set up by Animated.timing({ toValue: anotherValue }). Both can exist, so
  // stopTracking() clears both.
  private _trackingNode: { update?: () => void; __detach?: () => void } | null = null;
  _tracking: { source: AnimatedValue; child: () => void } | null = null;

  constructor(value: number = 0) {
    super();
    this._value = value;
  }

  setValue(value: number) {
    this._value = value;
    this._notify();
  }

  __getValue(): number {
    return this._value + this._offset;
  }

  // Offsets follow RN's semantics: the offset is added on read; flatten folds
  // it into the value; extract moves the value into the offset (the canonical
  // PanResponder drag pattern). None of the three notifies — matching RN's JS
  // driver, where offset changes surface on the NEXT value set (flatten and
  // extract additionally leave the observable value unchanged).
  setOffset(offset: number) {
    this._offset = offset;
  }

  flattenOffset() {
    this._value += this._offset;
    this._offset = 0;
  }

  extractOffset() {
    this._offset += this._value;
    this._value = 0;
  }
  /**
   * Drive this value from an animation object, as React Native's
   * AnimatedValue.animate() does: stop whatever is running, then start the new one,
   * feeding each frame back through setValue and reporting completion.
   *
   * KNOWN DIVERGENCE: this mock's own timing/spring/decay do NOT route through here.
   * They apply their target value synchronously (see createAnimation), whereas real
   * React Native's timing() calls value.animate(). So a suite spying on `animate` sees
   * nothing under engine:'mock' and a call under engine:'native'. Wiring them through
   * would mean reworking the synchronous-completion model a lot of tests depend on, so
   * the divergence is recorded in crosscheck/known-differences.json instead. Pinned by
   * a test, so changing it is a decision rather than an accident.
   *
   * React Native passes the previous animation and the node itself as the last two
   * arguments; both are forwarded so a caller supplying a real Animation sees the same
   * call shape.
   */
  animate(animation: any, callback?: Function): void {
    const previous = this._runningAnimation;
    this._runningAnimation?.stop?.();
    this._runningAnimation = animation;
    animation?.start?.(
      this.__getValue(),
      (value: number) => this.setValue(value),
      (result: unknown) => {
        this._runningAnimation = null;
        callback?.(result);
      },
      previous,
      this,
    );
  }

  // React Native puts these on AnimatedValue and AnimatedValueXY, NOT on the base
  // node — an interpolation is derived and cannot be animated directly. They lived on
  // the base class here, which handed them to every interpolation too.
  stopAnimation(callback?: Function) {
    this._runningAnimation?.stop?.();
    this._runningAnimation = null;
    callback?.(this.__getValue());
  }

  resetAnimation(callback?: Function) {
    this.stopAnimation(callback);
  }

  /**
   * Matches React Native: detach the current tracking node, if any. Also clears the
   * mock's own toValue-follows-value link, so a caller stopping tracking gets what the
   * name promises regardless of which mechanism set it up.
   */
  stopTracking(): void {
    this._trackingNode?.__detach?.();
    this._trackingNode = null;
    stopTrackingLink(this);
  }

  /**
   * Matches React Native: replace any existing tracking and kick the new one once so it
   * takes effect immediately rather than on the next frame.
   */
  track(tracking: { update?: () => void; __detach?: () => void } | null): void {
    this.stopTracking();
    this._trackingNode = tracking;
    this._trackingNode?.update?.();
  }
}

class AnimatedInterpolation extends AnimatedNode {
  private _parent: AnimatedNode;
  private _config: any;
  private _preparedString: PreparedStringInterp | null = null;

  constructor(parent: AnimatedNode, config: any) {
    super();
    this._parent = parent;
    this._config = config;
    const { inputRange, outputRange } = config;
    // Validate ranges eagerly, like RN's createInterpolation (monotonic input,
    // matched lengths, no [-Infinity, Infinity]).
    checkValidRanges(inputRange, outputRange);
    if (typeof outputRange[0] === "string") {
      this._preparedString = prepareStringInterpolation(outputRange);
    }
  }

  private _propagate = () => this._notify();

  protected override _attachToParents() {
    this._parent.__addChild(this._propagate);
  }

  protected override _detachFromParents() {
    this._parent.__removeChild(this._propagate);
  }

  __getValue(): number | string {
    const {
      inputRange,
      outputRange,
      extrapolate = "extend",
      extrapolateLeft,
      extrapolateRight,
      easing = IDENTITY_EASING,
    } = this._config;
    const input = Number(this._parent.__getValue());
    if (this._preparedString) {
      return interpolateString(
        this._preparedString,
        input,
        inputRange,
        extrapolate,
        extrapolateLeft,
        extrapolateRight,
        easing,
      );
    }
    return interpolateNumeric(
      input,
      inputRange,
      outputRange,
      extrapolate,
      extrapolateLeft,
      extrapolateRight,
      easing,
    );
  }

  interpolate(config: any): AnimatedNode {
    if (this._preparedString) {
      // Chaining off a string/color interpolation is invalid in RN (the parent
      // value is no longer numeric). Match that by throwing.
      throw new Error("Cannot chain an interpolation off a string-valued interpolation");
    }
    return super.interpolate(config);
  }
}

// A derived node computed from one or more inputs (add/multiply/…/diffClamp).
class AnimatedOp extends AnimatedNode {
  private _compute: () => number;
  private _parents: AnimatedNode[];
  private _propagate = () => this._notify();

  constructor(inputs: any[], compute: () => number) {
    super();
    this._compute = compute;
    this._parents = inputs.filter((i): i is AnimatedNode => i instanceof AnimatedNode);
  }

  protected override _attachToParents() {
    for (const parent of this._parents) parent.__addChild(this._propagate);
  }

  protected override _detachFromParents() {
    for (const parent of this._parents) parent.__removeChild(this._propagate);
  }

  __getValue(): number {
    return this._compute();
  }
}

/** Numeric value of an operand that may be a node, a number, or junk (→ 0). */
function operandValue(v: any): number {
  if (v instanceof AnimatedNode) {
    const n = Number(v.__getValue());
    return Number.isNaN(n) ? 0 : n;
  }
  return typeof v === "number" ? v : 0;
}

/**
 * React Native exposes its AnimatedEvent class as `Animated.Event`, in its own words
 * "so it can be used as a type for type checkers". That is what this covers: a named
 * class consumers can reference and instanceof against.
 *
 * `Animated.event()` in this mock returns a plain spy function rather than an instance
 * of this class, because suites assert on it with vi.fn matchers. So
 * `Animated.event(...) instanceof Animated.Event` is false here and true under real
 * React Native — a divergence the cross-check records rather than papers over.
 */
class AnimatedEvent {
  _argMapping: any[];
  _listeners: Function[] = [];

  constructor(argMapping: any[] = [], config?: { listener?: Function }) {
    this._argMapping = argMapping;
    if (config?.listener) this._listeners.push(config.listener);
  }

  __addListener(callback: Function): void {
    this._listeners.push(callback);
  }

  __removeListener(callback: Function): void {
    this._listeners = this._listeners.filter((l) => l !== callback);
  }

  __attach(): void {}
  __detach(): void {}
}

class AnimatedValueXY {
  x: AnimatedValue;
  y: AnimatedValue;
  private _listenerIdCounter = 0;
  private _joint: Map<string, { x: string; y: string }> = new Map();

  constructor(value?: { x: number; y: number }) {
    this.x = new AnimatedValue(value?.x ?? 0);
    this.y = new AnimatedValue(value?.y ?? 0);
  }

  setValue(value: { x: number; y: number }) {
    this.x.setValue(value.x);
    this.y.setValue(value.y);
  }

  setOffset(offset: { x: number; y: number }) {
    this.x.setOffset(offset.x);
    this.y.setOffset(offset.y);
  }

  flattenOffset() {
    this.x.flattenOffset();
    this.y.flattenOffset();
  }

  extractOffset() {
    this.x.extractOffset();
    this.y.extractOffset();
  }

  __getValue() {
    return { x: this.x.__getValue(), y: this.y.__getValue() };
  }

  getValue() {
    return this.__getValue();
  }

  stopAnimation(callback?: Function) {
    callback?.(this.__getValue());
  }

  resetAnimation(callback?: Function) {
    callback?.(this.__getValue());
  }

  // RN's ValueXY joint listener: the callback receives the {x, y} pair when
  // EITHER component moves.
  addListener(callback: Function) {
    const emit = () => callback(this.__getValue());
    const id = String(++this._listenerIdCounter);
    const pair = { x: this.x.addListener(emit), y: this.y.addListener(emit) };
    this._joint.set(id, pair);
    // Historical return shape: the per-axis ids (also accepted by removeListener).
    return pair;
  }

  removeListener(id: { x: string; y: string }) {
    this.x.removeListener(id.x);
    this.y.removeListener(id.y);
  }

  /**
   * ValueXY composes two AnimatedValues rather than extending AnimatedNode, so it does
   * not inherit these; React Native's does expose them.
   */
  hasListeners(): boolean {
    return this.x.hasListeners() || this.y.hasListeners();
  }

  /** React Native inherits this from AnimatedNode, where it returns __getValue(). */
  toJSON(): unknown {
    return { x: this.x.__getValue(), y: this.y.__getValue() };
  }

  removeAllListeners() {
    this.x.removeAllListeners();
    this.y.removeAllListeners();
    this._joint.clear();
  }

  getLayout() {
    return { left: this.x, top: this.y };
  }

  getTranslateTransform() {
    return [{ translateX: this.x }, { translateY: this.y }];
  }
}

const namedColorMap: Record<string, [number, number, number, number]> = {
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1],
  white: [255, 255, 255, 1],
  black: [0, 0, 0, 1],
  transparent: [0, 0, 0, 0],
  yellow: [255, 255, 0, 1],
  cyan: [0, 255, 255, 1],
  magenta: [255, 0, 255, 1],
};

function parseColorString(color: string): [number, number, number, number] {
  // Strip whitespace once (linear) so the rgb()/rgba() pattern needs no \s*
  // groups; overlapping \s* caused polynomial backtracking (ReDoS) on malformed
  // input like "rgb(9,9,9" followed by many spaces.
  const compact = color.replace(/\s+/g, "");
  const rgba = compact.match(/^rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+))?\)$/);
  if (rgba)
    return [
      parseInt(rgba[1]),
      parseInt(rgba[2]),
      parseInt(rgba[3]),
      rgba[4] != null ? parseFloat(rgba[4]) : 1,
    ];
  const hex8 = color.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (hex8)
    return [
      parseInt(hex8[1], 16),
      parseInt(hex8[2], 16),
      parseInt(hex8[3], 16),
      parseInt(hex8[4], 16) / 255,
    ];
  const hex6 = color.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (hex6) return [parseInt(hex6[1], 16), parseInt(hex6[2], 16), parseInt(hex6[3], 16), 1];
  const named = namedColorMap[color.toLowerCase()];
  if (named) return named;
  return [0, 0, 0, 1];
}

class AnimatedColor extends AnimatedNode {
  r: AnimatedValue;
  g: AnimatedValue;
  b: AnimatedValue;
  a: AnimatedValue;

  // React Native's AnimatedColor is animatable, so it carries these like
  // AnimatedValue does. They are NOT on the base node: an interpolation is derived and
  // cannot be animated.
  stopAnimation(callback?: Function) {
    callback?.(this.__getValue());
  }

  resetAnimation(callback?: Function) {
    this.stopAnimation(callback);
  }

  constructor(color?: any) {
    super();
    if (typeof color === "string") {
      const [r, g, b, a] = parseColorString(color);
      this.r = new AnimatedValue(r);
      this.g = new AnimatedValue(g);
      this.b = new AnimatedValue(b);
      this.a = new AnimatedValue(a);
    } else if (color && typeof color === "object" && color.r instanceof AnimatedValue) {
      this.r = color.r;
      this.g = color.g;
      this.b = color.b;
      this.a = color.a;
    } else if (color && typeof color === "object" && typeof color.r === "number") {
      this.r = new AnimatedValue(color.r);
      this.g = new AnimatedValue(color.g ?? 0);
      this.b = new AnimatedValue(color.b ?? 0);
      this.a = new AnimatedValue(color.a ?? 1);
    } else {
      this.r = new AnimatedValue(0);
      this.g = new AnimatedValue(0);
      this.b = new AnimatedValue(0);
      this.a = new AnimatedValue(1);
    }
    // Channel moves re-notify the color (live wrappers + listeners). Graph
    // children, not user listeners: a user's channel.removeAllListeners()
    // must not sever the color from its own channels.
    for (const channel of [this.r, this.g, this.b, this.a]) {
      channel.__addChild(() => this._notify());
    }
  }

  setValue(value: any) {
    if (typeof value === "string") {
      const [r, g, b, a] = parseColorString(value);
      this.r.setValue(r);
      this.g.setValue(g);
      this.b.setValue(b);
      this.a.setValue(a);
    } else if (value && typeof value === "object" && typeof value.r === "number") {
      this.r.setValue(value.r);
      this.g.setValue(value.g ?? 0);
      this.b.setValue(value.b ?? 0);
      this.a.setValue(value.a ?? 1);
    }
  }

  __getValue(): string {
    const r = Math.round(this.r.getValue());
    const g = Math.round(this.g.getValue());
    const b = Math.round(this.b.getValue());
    const a = this.a.getValue();
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  setOffset(_offset: any) {}
  flattenOffset() {}
}

function createAnimation(onStart?: () => void) {
  return {
    start: vi.fn((callback?: Function) => {
      onStart?.();
      callback?.({ finished: true });
    }),
    stop: vi.fn((callback?: Function) => {
      callback?.({ finished: false });
    }),
    reset: mockFn(),
  };
}

// Resolve an animated leaf (Value / Interpolation / Color) to its current plain
// value. Real RN writes the *current* numeric/string value onto the host's style,
// so a test asserting `toHaveStyle({ opacity: 0.3 })` against an Animated.Value(0.3)
// must see the number, not the node.
function resolveAnimatedLeaf(v: any): any {
  if (v instanceof AnimatedNode) return v.__getValue();
  if (v && typeof v === "object" && typeof v.__getValue === "function") return v.__getValue();
  if (v && typeof v === "object" && !Array.isArray(v) && typeof v.getValue === "function") {
    return v.getValue();
  }
  return v;
}

/** A style with its animated nodes resolved: each value by itself, however nested the arrays. */
function resolveAnimatedStyle(style: any): any {
  if (Array.isArray(style)) return style.map(resolveAnimatedStyle);
  // The style itself might be an animated node (e.g. style={anim}).
  const asLeaf = resolveAnimatedLeaf(style);
  if (asLeaf !== style || !style || typeof style !== "object") return asLeaf;
  return Object.fromEntries(
    Object.entries(style).map(([key, value]) => {
      const leaf = resolveAnimatedLeaf(value);
      return [key, leaf === value ? resolveAnimatedNodes(value) : leaf];
    }),
  );
}

/** The animated nodes in a style, found where `resolveAnimatedStyle` resolves them. */
function collectStyleNodes(style: any, out: Set<AnimatedNode>) {
  if (Array.isArray(style)) for (const inner of style) collectStyleNodes(inner, out);
  else if (style instanceof AnimatedNode) out.add(style);
  else if (style && typeof style === "object")
    for (const value of Object.values(style)) collectAnimatedNodes(value, out);
}

/** A plain object, as React Native's AnimatedObject has it: not a class's, not an element. */
function isPlainObject(value: any): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || React.isValidElement(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** The animated nodes in `value`, as deep as React Native looks for them (AnimatedObject.js). */
function collectAnimatedNodes(value: unknown, out: Set<AnimatedNode>, depth = 0) {
  if (depth >= 5) return;
  if (value instanceof AnimatedNode) out.add(value);
  else if (Array.isArray(value))
    for (const element of value) collectAnimatedNodes(element, out, depth + 1);
  else if (isPlainObject(value))
    for (const key of Object.keys(value)) collectAnimatedNodes(value[key], out, depth + 1);
}

/** `value` with the current value of each animated node in it. */
function resolveAnimatedNodes(value: unknown, depth = 0): unknown {
  if (depth >= 5) return value;
  if (value instanceof AnimatedNode) return value.__getValue();
  if (Array.isArray(value)) return value.map((element) => resolveAnimatedNodes(element, depth + 1));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, resolveAnimatedNodes(inner, depth + 1)]),
  );
}

/**
 * `props` with the current values of the animated nodes in them, re-rendering when one
 * changes: the mock equivalent of real RN's createAnimatedComponent update path (which
 * forceUpdate's under the test renderer). Re-subscribes each render because the props (and
 * the nodes inside them) may be new objects every render. A prop without nodes is passed on
 * as it is, so a memoized component below does not re-render for it.
 */
function useAnimatedProps(props: Record<string, unknown>): Record<string, unknown> {
  const [, force] = React.useReducer((n: number) => n + 1, 0);
  const nodes = new Set<AnimatedNode>();
  const resolved: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(props)) {
    const own = new Set<AnimatedNode>();
    if (name === "style") collectStyleNodes(value, own);
    else collectAnimatedNodes(value, own);
    own.forEach((node) => nodes.add(node));
    if (name === "style") resolved[name] = resolveAnimatedStyle(value);
    else resolved[name] = own.size > 0 ? resolveAnimatedNodes(value) : value;
  }
  React.useEffect(() => {
    if (nodes.size === 0) return undefined;
    // Graph children (like real RN's attached views), so the subscription
    // survives a user's removeAllListeners() — and lazily attaches any
    // render-constructed derived nodes to their sources.
    for (const node of nodes) node.__addChild(force);
    return () => {
      for (const node of nodes) node.__removeChild(force);
    };
  });
  return resolved;
}

/** `component`, rendered with the current values of the animated nodes in its props. */
function animated(component: any, displayName: string, defaults?: object) {
  const Component = React.forwardRef((given: any, ref: any) => {
    const props = useAnimatedProps({ ...defaults, ...given });
    return React.createElement(component, { ...props, ref });
  });
  Component.displayName = displayName;
  return Component;
}

function createAnimatedWrapper(displayName: string) {
  // Render the *base* host (e.g. "Text", "View") — not "Animated.Text" — so RNTL's
  // host-component detection (queryByText only descends into Text hosts) and real RN
  // agree. The Animated.* component still carries its own displayName for identity.
  const hostName = displayName.replace(/^Animated\./, "");
  return animated(hostComponent(hostName), displayName);
}

function stopTrackingLink(value: AnimatedValue) {
  if (value._tracking) {
    value._tracking.source.__removeChild(value._tracking.child);
    value._tracking = null;
  }
}

function startTracking(value: AnimatedValue, toValue: any) {
  // Always stop previous tracking
  stopTrackingLink(value);

  if (toValue instanceof AnimatedValue) {
    // Track the source value — as a graph child (real RN's TrackingAnimatedNode
    // is a child too, so it survives the source's removeAllListeners()).
    value.setValue(toValue.getValue());
    const child = () => value.setValue(toValue.__getValue());
    toValue.__addChild(child);
    value._tracking = { source: toValue, child };
  } else {
    value.setValue(toValue);
  }
}

// Stateful diffClamp: accumulates deltas of its input, clamped (RN semantics).
class AnimatedDiffClamp extends AnimatedNode {
  private _current: number;

  constructor(a: any, min: number, max: number) {
    super();
    let lastInput = operandValue(a);
    this._current = Math.min(Math.max(lastInput, min), max);
    if (a instanceof AnimatedNode) {
      // Permanent graph child (not a lazy attach): the clamp accumulates
      // HISTORY, so it must observe every parent move even while unobserved
      // itself — and must survive the parent's removeAllListeners().
      a.__addChild(() => {
        const value = Number(a.__getValue());
        const diff = value - lastInput;
        lastInput = value;
        this._current = Math.min(Math.max(this._current + diff, min), max);
        this._notify();
      });
    }
  }

  __getValue(): number {
    return this._current;
  }
}

/** The scrolling components that `Animated` has its own of. */
interface ScrollingComponents {
  ScrollView: React.ElementType;
  FlatList: React.ElementType;
  SectionList: React.ElementType;
}

export function createAnimatedMock({
  ScrollView = hostComponent("ScrollView"),
  FlatList = hostComponent("FlatList"),
  SectionList = hostComponent("SectionList"),
}: Partial<ScrollingComponents> = {}) {
  return {
    Value: AnimatedValue,
    ValueXY: AnimatedValueXY,
    // React Native exports these classes "for ease of type checking" — consumers use
    // them for instanceof checks, so the mock has to expose the same names.
    Node: AnimatedNode,
    Interpolation: AnimatedInterpolation,
    Event: AnimatedEvent,
    /**
     * React Native attaches a native event handler to a view and hands back a detach
     * function. There is no native side here, so this records nothing and returns the
     * same shape — enough for a caller to attach and detach without throwing.
     */
    attachNativeEvent: vi.fn((_viewRef: any, _eventName: string, _argMapping: any[]) => ({
      detach() {},
    })),
    Color: AnimatedColor,
    timing: vi.fn((value: any, config: any) => {
      return createAnimation(() => {
        if (value instanceof AnimatedValue && config?.toValue != null) {
          startTracking(value, config.toValue);
        }
      });
    }),
    spring: vi.fn((value: any, config: any) => {
      return createAnimation(() => {
        if (value instanceof AnimatedValue && config?.toValue != null) {
          startTracking(value, config.toValue);
        }
      });
    }),
    decay: vi.fn((_value: any, _config: any) => createAnimation()),
    sequence: vi.fn((animations: any[]) => {
      let current = 0;
      let cb: Function | undefined;
      return {
        start: vi.fn((endCallback?: Function) => {
          cb = endCallback;
          if (animations.length === 0) {
            cb?.({ finished: true });
            return;
          }
          // If restarting after finish, reset to beginning
          if (current >= animations.length) {
            current = 0;
          }
          const runNext = (result: { finished: boolean }) => {
            if (!result.finished) {
              cb?.({ finished: false });
              return;
            }
            current++;
            if (current >= animations.length) {
              cb?.({ finished: true });
              return;
            }
            animations[current]?.start(runNext);
          };
          animations[current]?.start(runNext);
        }),
        stop: vi.fn(() => {
          if (current < animations.length) {
            animations[current]?.stop?.();
          }
        }),
        reset: vi.fn(() => {
          current = 0;
          for (const anim of animations) {
            anim?.reset?.();
          }
        }),
      };
    }),
    parallel: vi.fn((animations: any[]) => {
      let doneCount = 0;
      let hasBeenStopped = false;
      let cb: Function | undefined;
      const validAnims = animations.filter(Boolean);
      return {
        start: vi.fn((endCallback?: Function) => {
          cb = endCallback;
          doneCount = 0;
          hasBeenStopped = false;
          if (validAnims.length === 0) {
            cb?.({ finished: true });
            return;
          }
          validAnims.forEach((anim) => {
            anim.start((result: { finished: boolean }) => {
              doneCount++;
              if (!result.finished && !hasBeenStopped) {
                hasBeenStopped = true;
                // Stop all other animations that haven't finished
                validAnims.forEach((other) => {
                  if (other !== anim) {
                    other.stop?.();
                  }
                });
              }
              if (doneCount >= validAnims.length) {
                cb?.(result);
              }
            });
          });
        }),
        stop: vi.fn(() => {
          hasBeenStopped = true;
          validAnims.forEach((anim) => {
            anim.stop?.();
          });
        }),
        reset: vi.fn(() => {
          for (const anim of validAnims) {
            anim?.reset?.();
          }
        }),
      };
    }),
    stagger: vi.fn((_time: number, animations: any[]) => {
      // In the mock, stagger behaves like parallel — all start immediately (synchronous)
      const validAnims = animations.filter(Boolean);
      let doneCount = 0;
      let hasBeenStopped = false;
      return {
        start: vi.fn((endCallback?: Function) => {
          doneCount = 0;
          hasBeenStopped = false;
          if (validAnims.length === 0) {
            endCallback?.({ finished: true });
            return;
          }
          validAnims.forEach((anim) => {
            anim.start?.((result: { finished: boolean }) => {
              doneCount++;
              if (!result.finished && !hasBeenStopped) {
                hasBeenStopped = true;
                validAnims.forEach((other) => {
                  if (other !== anim) other.stop?.();
                });
              }
              if (doneCount >= validAnims.length) {
                endCallback?.(result);
              }
            });
          });
        }),
        stop: vi.fn(() => {
          hasBeenStopped = true;
          validAnims.forEach((anim) => anim.stop?.());
        }),
        reset: vi.fn(() => {
          validAnims.forEach((anim) => anim.reset?.());
        }),
      };
    }),
    loop: vi.fn((animation: any, config?: any) => {
      const iterations = config?.iterations;
      const resetBeforeIteration = config?.resetBeforeIteration !== false;
      let stopped = false;
      let startCallback: Function | undefined;
      return {
        start: vi.fn((endCallback?: Function) => {
          stopped = false;
          startCallback = endCallback;
          if (iterations === 0) {
            endCallback?.({ finished: true });
            return;
          }
          let iterationCount = 0;
          const onIteration = (result: { finished: boolean }) => {
            if (stopped || !result.finished) {
              startCallback?.(result);
              return;
            }
            iterationCount++;
            if (iterations != null && iterations > 0 && iterationCount >= iterations) {
              startCallback?.({ finished: true });
              return;
            }
            // Continue looping
            if (resetBeforeIteration) {
              animation.reset?.();
            }
            animation.start(onIteration);
          };
          if (resetBeforeIteration) {
            animation.reset?.();
          }
          animation.start(onIteration);
        }),
        stop: vi.fn(() => {
          stopped = true;
          animation.stop?.();
        }),
        reset: vi.fn(() => {
          animation.reset?.();
        }),
      };
    }),
    delay: vi.fn((_time: number) => {
      // Synchronous in mock — no real delay needed for testing
      return createAnimation();
    }),
    // Arithmetic combinators are LIVE derived nodes: they recompute from their
    // operands on every read and re-notify when any operand moves (real RN
    // semantics — previously these returned dead snapshots).
    add: vi.fn((a: any, b: any) => new AnimatedOp([a, b], () => operandValue(a) + operandValue(b))),
    subtract: vi.fn(
      (a: any, b: any) => new AnimatedOp([a, b], () => operandValue(a) - operandValue(b)),
    ),
    multiply: vi.fn(
      (a: any, b: any) => new AnimatedOp([a, b], () => operandValue(a) * operandValue(b)),
    ),
    divide: vi.fn(
      (a: any, b: any) =>
        new AnimatedOp([a, b], () => {
          const divisor = operandValue(b);
          // Historical mock behavior (pinned by the conformance suite): 0, not Infinity.
          return divisor === 0 ? 0 : operandValue(a) / divisor;
        }),
    ),
    modulo: vi.fn(
      (a: any, modulus: number) =>
        new AnimatedOp([a], () => ((operandValue(a) % modulus) + modulus) % modulus),
    ),
    diffClamp: vi.fn((a: any, min: number, max: number) => new AnimatedDiffClamp(a, min, max)),
    event: vi.fn((argMapping: any[], config?: any) => {
      const handler = vi.fn((...args: any[]) => {
        // Walk the arg mapping and extract values from the event args
        argMapping.forEach((mapping, index) => {
          if (mapping && args[index]) {
            traverseMapping(mapping, args[index]);
          }
        });
        config?.listener?.(...args);
      });
      function traverseMapping(mapping: any, value: any) {
        if (mapping instanceof AnimatedValue && typeof value === "number") {
          mapping.setValue(value);
          return;
        }
        if (
          typeof mapping === "object" &&
          mapping !== null &&
          typeof value === "object" &&
          value !== null
        ) {
          for (const key of Object.keys(mapping)) {
            if (key in value) {
              traverseMapping(mapping[key], value[key]);
            }
          }
        }
      }
      return handler;
    }),
    forkEvent: vi.fn((handler: any, listener: Function) => {
      return (...args: any[]) => {
        if (typeof handler === "function") {
          handler(...args);
        } else if (handler && handler.__isNative) {
          // Native event handler — skip
        }
        listener(...args);
      };
    }),
    unforkEvent: mockFn(),
    createAnimatedComponent: vi.fn((given: any) => {
      // A host name (createAnimatedComponent("View")) renders through its host class.
      const component = typeof given === "string" ? hostComponent(given) : given;
      return animated(
        component,
        `Animated(${component.displayName || component.name || "Component"})`,
      );
    }),
    View: createAnimatedWrapper("Animated.View"),
    Text: createAnimatedWrapper("Animated.Text"),
    Image: createAnimatedWrapper("Animated.Image"),
    ScrollView: animated(ScrollView, "Animated.ScrollView", { scrollEventThrottle: 0.0001 }),
    FlatList: animated(FlatList, "Animated.FlatList"),
    SectionList: animated(SectionList, "Animated.SectionList"),
  };
}

// Node classes exported for the registry's useAnimatedValue/XY/Color hooks —
// they must construct values without rebuilding the whole Animated namespace.
export { AnimatedNode, AnimatedValue, AnimatedValueXY, AnimatedColor };
