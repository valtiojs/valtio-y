import * as Y from "yjs";
import type { SynchronizationState } from "./synchronization-state";
import type { Logger } from "./logger";
import {
  isYArray,
  isYMap,
  isYAbstractType,
  isYSharedContainer,
} from "./guards";
import { isPlainObject } from "./types";
import { ValtioYValidationError } from "./errors";

/**
 * Error message constants (DRY principle - single source of truth)
 */
const ERROR_UNDEFINED =
  "[valtio-y] undefined is not allowed in shared state. Use null, delete the key, or omit the field.";
const ERROR_UNDEFINED_IN_OBJECT =
  "[valtio-y] undefined is not allowed in objects for shared state. Use null, delete the key, or omit the field.";
const ERROR_FUNCTION =
  "[valtio-y] Unable to convert function. Functions are not allowed in shared state.";
const ERROR_SYMBOL =
  "[valtio-y] Unable to convert symbol. Symbols are not allowed in shared state.";
const ERROR_BIGINT =
  "[valtio-y] Unable to convert BigInt. BigInt is not allowed in shared state.";
const ERROR_NON_FINITE =
  "[valtio-y] Infinity and NaN are not allowed in shared state. Only finite numbers are supported.";
const ERROR_REPARENTING =
  "[valtio-y] Cannot re-assign a collaborative object that is already in the document. " +
  "If you intended to move or copy this object, you must explicitly create a deep clone of it " +
  "at the application layer before assigning it.";
const ERROR_UNSUPPORTED_Y_TYPE =
  "[valtio-y] Only Y.Map and Y.Array instances are supported in shared state. " +
  "Convert other Y.js types to plain data before assigning them.";

const createUnsupportedObjectError = (ctorName: string): string =>
  `[valtio-y] Unable to convert non-plain object of type "${ctorName}". ` +
  "Only plain objects/arrays/primitives are supported. Use explicit conversion for Date, RegExp, etc.";

/**
 * Throws if a Y.js type is already parented (attached to a document).
 * Re-parenting Y.js types can cause data corruption, so we forbid it.
 */
function throwIfReparenting(yType: Y.AbstractType<unknown>): void {
  if (yType.parent !== null) {
    throw new ValtioYValidationError(ERROR_REPARENTING, yType, "reparenting");
  }
}

/**
 * Recursively converts a Yjs shared type (or primitive) into a plain JavaScript object/array.
 */
export function yTypeToPlainObject(yValue: unknown): unknown {
  if (isYMap(yValue)) {
    const entries = Array.from(yValue.entries()).map(
      ([key, value]) => [key, yTypeToPlainObject(value)] as const,
    );
    return Object.fromEntries(entries);
  }
  if (isYArray(yValue)) {
    return yValue.toArray().map(yTypeToPlainObject);
  }
  return yValue;
}

/**
 * Validates a value before it can be assigned to shared state.
 * Throws synchronously if the value is not supported.
 * This is used by the bridge to validate values before enqueueing.
 */
export function validateValueForSharedState(jsValue: unknown): void {
  // Check for re-parenting of existing Y types
  if (isYAbstractType(jsValue)) {
    if (!isYSharedContainer(jsValue)) {
      throw new ValtioYValidationError(
        ERROR_UNSUPPORTED_Y_TYPE,
        jsValue,
        "unsupported-y-type",
      );
    }
    throwIfReparenting(jsValue);
    return; // Supported Y types are valid
  }

  // Check primitive types
  if (jsValue === null || typeof jsValue !== "object") {
    if (jsValue === undefined) {
      throw new ValtioYValidationError(ERROR_UNDEFINED, jsValue, "undefined");
    }

    const t = typeof jsValue;
    if (t === "function") {
      throw new ValtioYValidationError(ERROR_FUNCTION, jsValue, "function");
    }
    if (t === "symbol") {
      throw new ValtioYValidationError(ERROR_SYMBOL, jsValue, "symbol");
    }
    if (t === "bigint") {
      throw new ValtioYValidationError(ERROR_BIGINT, jsValue, "bigint");
    }
    if (t === "number" && !Number.isFinite(jsValue as number)) {
      throw new ValtioYValidationError(ERROR_NON_FINITE, jsValue, "non-finite");
    }
    return; // Valid primitive
  }

  // Arrays and plain objects are valid (will be recursively validated during conversion)
  if (Array.isArray(jsValue) || isPlainObject(jsValue)) return;

  // Unknown object types are invalid
  const ctorName =
    (jsValue as { constructor?: { name?: string } }).constructor?.name ??
    "UnknownObject";
  throw new ValtioYValidationError(
    createUnsupportedObjectError(ctorName),
    jsValue,
    "non-plain",
  );
}

/**
 * Recursively validates complex values (arrays/objects) before enqueueing writes.
 * Ensures we synchronously reject unsupported structures (e.g., undefined inside objects).
 *
 * @param jsValue - The value that is assigned
 * @param state - Synchronization state, to tell which objects are part of the shared state already
 */
export function validateDeepForSharedState(
  jsValue: unknown,
  state?: SynchronizationState,
): void {
  // Y types are valid, but check for forbidden re-parenting
  if (isYAbstractType(jsValue)) {
    if (!isYSharedContainer(jsValue)) {
      throw new ValtioYValidationError(
        ERROR_UNSUPPORTED_Y_TYPE,
        jsValue,
        "unsupported-y-type",
      );
    }
    throwIfReparenting(jsValue);
    return;
  }

  // Primitives: validate and return
  if (jsValue === null || typeof jsValue !== "object") {
    validateValueForSharedState(jsValue);
    return;
  }

  // What the state holds was validated before, or it comes from the document. There, other Yjs
  // clients can have put values that valtio-y does not accept, and these must not keep an object from
  // being moved. Its objects are still visited, because the value must not contain itself.
  if (state?.unsubscribers.has(jsValue)) {
    for (const child of Object.values(jsValue)) {
      if (isYAbstractType(child) || state.valtioProxyToYType.has(child)) {
        validateDeepForSharedState(child, state);
      }
    }
    return;
  }

  // Arrays: validate all elements
  if (Array.isArray(jsValue)) {
    for (const item of jsValue) {
      validateDeepForSharedState(item, state);
    }
    return;
  }

  // Plain objects: reject undefined values and recurse
  if (isPlainObject(jsValue)) {
    for (const [_key, value] of Object.entries(jsValue)) {
      if (value === undefined) {
        throw new ValtioYValidationError(
          ERROR_UNDEFINED_IN_OBJECT,
          jsValue,
          "undefined-in-object",
        );
      }
      validateDeepForSharedState(value, state);
    }
    return;
  }

  // Unknown object types are invalid (same rule as validateValueForSharedState)
  const ctorName =
    (jsValue as { constructor?: { name?: string } }).constructor?.name ??
    "UnknownObject";
  throw new ValtioYValidationError(
    createUnsupportedObjectError(ctorName),
    jsValue,
    "non-plain",
  );
}

/**
 * Recursively converts a plain JavaScript object/array (or primitive) into Yjs shared types.
 * Enforces re-parenting restrictions for collaborative objects.
 *
 * Controller proxies are converted like plain objects, also when they have a Y type already: Yjs can
 * neither move a type nor use it in two places.
 *
 * IMPORTANT: This function assumes input is pre-validated at trust boundaries.
 * Callers MUST call validateDeepForSharedState() before calling this function.
 * Defensive checks remain for fundamentally invalid types as a fail-safe.
 *
 * @param jsValue - The JavaScript value to convert
 * @param state - Synchronization state, which remembers what each new Y type was written from
 * @param _logger - Logger instance (currently unused, reserved for future debugging)
 */
export function plainObjectToYType(
  jsValue: unknown,
  state: SynchronizationState,
  _logger: Logger,
): unknown {
  // Already a Yjs value: check for forbidden re-parenting
  if (isYAbstractType(jsValue)) {
    if (!isYSharedContainer(jsValue)) {
      throw new ValtioYValidationError(
        ERROR_UNSUPPORTED_Y_TYPE,
        jsValue,
        "unsupported-y-type",
      );
    }
    throwIfReparenting(jsValue);
    return jsValue;
  }

  // Defensive validation for primitives (fail-safe if called without proper validation)
  // Primary validation should happen at trust boundaries via validateDeepForSharedState
  if (jsValue === null || typeof jsValue !== "object") {
    // Quick defensive checks for fundamentally invalid primitives
    if (jsValue === undefined) {
      throw new ValtioYValidationError(ERROR_UNDEFINED, jsValue, "undefined");
    }
    const t = typeof jsValue;
    if (t === "function") {
      throw new ValtioYValidationError(ERROR_FUNCTION, jsValue, "function");
    }
    if (t === "symbol") {
      throw new ValtioYValidationError(ERROR_SYMBOL, jsValue, "symbol");
    }
    if (t === "bigint") {
      throw new ValtioYValidationError(ERROR_BIGINT, jsValue, "bigint");
    }
    if (t === "number" && !Number.isFinite(jsValue as number)) {
      throw new ValtioYValidationError(ERROR_NON_FINITE, jsValue, "non-finite");
    }
    return jsValue;
  }

  const convert = state.valtioProxyToYType.has(jsValue)
    ? controllerValueToYType
    : plainObjectToYType;

  if (Array.isArray(jsValue)) {
    const yArray = new Y.Array();
    // This filter only skips holes, so `delete list[i]` removes the item.
    const items = jsValue.filter(() => true);
    yArray.insert(
      0,
      items.map((v) => convert(v, state, _logger)),
    );
    state.yTypeToWrittenValue.set(yArray, jsValue);
    return yArray;
  }

  // Only convert plain objects.
  if (isPlainObject(jsValue)) {
    const yMap = new Y.Map();
    for (const [key, value] of Object.entries(jsValue)) {
      yMap.set(key, convert(value, state, _logger));
    }
    state.yTypeToWrittenValue.set(yMap, jsValue);
    return yMap;
  }

  // Defensive check: Unknown object types (should have been caught by validation layer)
  // This is a fail-safe in case converter is called without proper validation
  const ctorName = jsValue.constructor?.name ?? "UnknownObject";
  throw new ValtioYValidationError(
    createUnsupportedObjectError(ctorName),
    jsValue,
    "non-plain",
  );
}

/**
 * Converts a value that a controller holds. It was validated when it was assigned, or it comes from
 * the document. Plain JSON in it was written by another Yjs client, and stays plain JSON for it.
 */
export function controllerValueToYType(
  value: unknown,
  state: SynchronizationState,
  logger: Logger,
): unknown {
  return isYAbstractType(value) || state.valtioProxyToYType.has(value as object)
    ? plainObjectToYType(value, state, logger)
    : copyJson(value);
}

function copyJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyJson);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, copyJson(child)]),
  );
}
