/**
 * Types for errors.mjs. Hand-written because the implementation is plain .mjs — see the
 * comment there for why it cannot be TypeScript.
 */

/**
 * Stable identifiers for the failures this package raises. They are part of the public
 * surface: renaming one is a breaking change for anyone branching on it.
 */
export type VitestNativeErrorCode =
  | "INVALID_OPTION"
  | "UNKNOWN_OPTION"
  | "UNSUPPORTED_PEER"
  | "UNSUPPORTED_NODE"
  | "VITEST_TWIN_INSTANCE"
  | "CONTEXT_INVALID"
  | "RESOLVER_INPUT_MISMATCH"
  | "RESOLVER_INPUTS_MISSING"
  | "RESOLVER_ERROR"
  | "BRIDGE_UNAVAILABLE"
  | "BRIDGE_FILE_REFUSED"
  | "VITE_FETCH_TIMEOUT"
  | "VITE_FETCH_FAILED"
  | "BRIDGE_CONTRACT_CHANGED"
  | "REQUIRE_OF_ASYNC_VITE_MODULE"
  | "REQUIRE_OF_EVALUATING_VITE_MODULE"
  | "BRIDGED_EVALUATION_FAILED"
  | "UNSUPPORTED_POOL"
  | "INLINE_BREAKS_OWNERSHIP"
  | "MODULE_OWNER_CONFLICT"
  | "SOURCE_EVALUATED_TWICE"
  | "PACKAGE_LOADED_TWICE"
  | "ENGINE_REQUIRES_BABEL"
  | "MOCKS_REQUIRE_MOCK_ENGINE"
  | "METRO_CONFIG_LOAD_FAILED"
  | "METRO_PROFILE_INVALID"
  | "TRANSFORM_FAILED"
  | "UNTRANSPILED_PACKAGE"
  | "UNDECLARED_DEPENDENCY_UNCOMPILED"
  | "HOT_WORKER_ENV"
  | "HOT_WORKER_PRELOAD"
  | "HOT_RUNTIME_UNAVAILABLE"
  | "HOT_MEMORY_UNBOUNDED"
  | "HOT_RUNTIME_OVERRIDDEN"
  | "SHARED_VITE_SERVER"
  | "NITRO_HYBRID_OBJECT_UNAVAILABLE"
  | "HOT_MEMORY_BUDGET_EXCEEDED"
  | "HOT_STATE_CAPTURE_FAILED"
  | "HOT_STATE_RESTORE_FAILED"
  | "HOT_CJS_CACHE_RESET"
  | "HOT_RESIDENT_UNUSABLE"
  | "HOT_FILE_NOT_RUN"
  | "PROJECT_BABEL_COMMONJS"
  | "PRESET_UNAVAILABLE"
  | "PRESET_NOT_PREPARED"
  | "PRESET_REACT_MISMATCH"
  | "WRONG_ENGINE_FOR_HELPER"
  | "HELPERS_BEFORE_SETUP"
  | "JEST_API_UNSUPPORTED"
  | "REQUIRE_ACTUAL_ALIAS_UNSUPPORTED"
  | "JS_SPECIFIER_FOR_TS_SOURCE"
  | "JEST_MOCK_FACTORY_CYCLE"
  | "JEST_MOCK_MISSING_EXPORT"
  | "JEST_COMPAT_SETUP_MISSING"
  | "JEST_BINDING_NOT_FOLLOWED"
  | "JEST_MOCK_VI_UNAVAILABLE"
  | "BABEL_IGNORES_FILE"
  | "LIBRARY_REGISTRY_FAILED"
  | "UNKNOWN_DISPATCH_STEP"
  | "MOCK_NOT_SEEN_BY_NODE"
  | "IMPORT_META_IN_NODE_OWNED"
  | "MATCHER_BAD_RECEIVER"
  | "COMPARE_REPORT_INVALID";

export interface VitestNativeErrorOptions {
  cause?: unknown;
  /** A docs URL appended to the message, since fields do not reach the reporter. */
  docs?: string;
}

export declare class VitestNativeError extends Error {
  readonly code: VitestNativeErrorCode;
  constructor(code: VitestNativeErrorCode, message: string, options?: VitestNativeErrorOptions);
}

export declare class VitestNativeTypeError extends TypeError {
  readonly code: VitestNativeErrorCode;
  constructor(code: VitestNativeErrorCode, message: string, options?: VitestNativeErrorOptions);
}

export declare function isVitestNativeError(
  error: unknown,
): error is VitestNativeError | VitestNativeTypeError;
