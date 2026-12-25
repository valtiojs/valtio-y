// Bridge/Router layer
//
// Responsibility:
// - Materialize real Valtio proxies for Yjs shared types (currently Y.Map).
// - Maintain stable identity via caches (Y type <-> Valtio proxy) inside a context.
// - Reflect local Valtio writes back to Yjs minimally (set/delete) inside
//   transactions tagged with VALTIO_Y_ORIGIN.
// - Lazily create nested controllers when a Y value is another Y type.
import * as Y from "yjs";
import * as valtioVanilla from "valtio/vanilla";

const { getVersion, proxy, subscribe } = valtioVanilla;

// Enable ops in subscribe callback - required for valtio-y to receive change operations
// This is a global opt-in as of valtio v2.x (see https://github.com/pmndrs/valtio/pull/1189)
// We check for existence to maintain backwards compatibility with older valtio versions
if (
  "unstable_enableOp" in valtioVanilla &&
  typeof valtioVanilla.unstable_enableOp === "function"
) {
  valtioVanilla.unstable_enableOp(true);
}

import type { YSharedContainer } from "../core/yjs-types";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import { isYSharedContainer, isYMap } from "../core/guards";
import { planMapOps } from "../planning/map-ops-planner";
import { validateDeepForSharedState } from "../core/converter";
import { safeStringify } from "../utils/logging";
import {
  isInDocument,
  isPlainObject,
  isRawArrayLengthOp,
  isRawDeleteArrayOp,
  isRawSetArrayOp,
  type RawValtioOperation,
} from "../core/types";
import { itemsCutOff } from "../scheduling/array-apply";
import type { PendingArrayChange } from "../scheduling/batch-types";
import { normalizeIndex } from "../utils/index-utils";
import { unwrapProxy } from "../utils/unwrap-proxy";
import {
  filterMapOperations,
  itemsBefore,
  rollbackMapChanges,
  trackArrayGap,
  undoArraySet,
} from "./controller-helpers";

/**
 * Returns what the state holds for an assigned value. An object is replaced by a copy that is a
 * controller from the start, so a reference that is read back from the state stays valid once the
 * object is written. The original is left alone, because it belongs to the app: it can be a constant
 * that is assigned many times, or a frozen snapshot.
 */
function copyIntoState(
  coordinator: ValtioYjsCoordinator,
  value: unknown,
): unknown {
  if (value === undefined) return null;
  if (!Array.isArray(value) && !isPlainObject(value)) return value;
  const { state } = coordinator;
  if (state.valtioProxyToYType.has(value)) return reconnect(coordinator, value);

  const copy = (child: unknown) => copyIntoState(coordinator, child);
  const content = Array.isArray(value) ? [...value] : { ...value };
  // The Y type only stands in for the one that is created when the object is written.
  const controller = Array.isArray(content)
    ? createController(coordinator, new Y.Array(), content.map(copy))
    : createController(
        coordinator,
        new Y.Map(),
        Object.fromEntries(
          Object.entries(content).map(([key, child]) => [key, copy(child)]),
        ),
      );
  state.assignedObjects.set(controller, { original: value, content });
  return controller;
}

/**
 * Makes sure that an object which was in the state before, and everything in it, is connected. It is
 * not copied, so that references to it are valid again, and also those to objects that the app has put
 * into it in the meantime.
 */
function reconnect(
  coordinator: ValtioYjsCoordinator,
  value: Record<string, unknown> | unknown[],
): unknown {
  const { state } = coordinator;
  const yType = state.valtioProxyToYType.get(value);
  if (isInDocument(yType)) return value;

  if (!yType) {
    // The app can also have put something into it that is frozen, like a snapshot.
    const isEditable = getVersion(value) !== undefined;
    if (!isEditable || !Object.isExtensible(value)) {
      return copyIntoState(coordinator, value);
    }
    state.bind(Array.isArray(value) ? new Y.Array() : new Y.Map(), value);
  }
  for (const [key, child] of Object.entries(value)) {
    if (!Array.isArray(child) && !isPlainObject(child)) continue;
    const own = reconnect(coordinator, child);
    if (own !== child) (value as Record<string, unknown>)[key] = own;
  }
  if (!state.unsubscribers.has(value)) connect(coordinator, value);
  return value;
}

/** Creates the Valtio proxy that stands for a Y type in the state. */
function createController<T extends Record<string, unknown> | unknown[]>(
  coordinator: ValtioYjsCoordinator,
  yType: YSharedContainer,
  content: T,
): T {
  const controller = proxy(content);
  coordinator.state.bind(yType, controller);
  connect(coordinator, controller);
  return controller;
}

/** Makes a controller pass on what the app changes in it. */
function connect(
  coordinator: ValtioYjsCoordinator,
  controller: Record<string, unknown> | unknown[],
): void {
  const unsubscribe = Array.isArray(controller)
    ? attachValtioArraySubscription(coordinator, controller)
    : attachValtioMapSubscription(coordinator, controller);
  coordinator.state.unsubscribers.set(controller, unsubscribe);
}

// Subscribe to a Valtio array proxy and note when the list itself changes.
// Valtio -> Yjs (array):
// - New items are validated here, so that an invalid one is rejected where it is assigned.
// - New objects are replaced by controllers right away (see copyIntoState).
// - What changed is worked out when the change is written (see applyArrayChanges).
// - Nested edits are handled by the nested controller's own subscription.
function attachValtioArraySubscription(
  coordinator: ValtioYjsCoordinator,
  arrProxy: unknown[],
): () => void {
  const { state } = coordinator;
  const items = unwrapProxy(arrProxy);
  let replacement: unknown;

  return subscribe(
    arrProxy,
    (ops: unknown[]) => {
      if (isReplacementBy(replacement, ops)) {
        replacement = undefined;
        return;
      }
      if (state.isReconciling || state.isDisposed) return;

      coordinator.logger.debug("[controller][array] ops", () =>
        safeStringify(ops),
      );

      const yArray = state.valtioProxyToYType.get(arrProxy) as Y.Array<unknown>;
      for (const op of ops) {
        if (isRawSetArrayOp(op)) {
          const index = normalizeIndex(op[1][0]);
          const [, , value, previous] = op;
          const change = coordinator.enqueueArrayChange(yArray, () =>
            itemsBefore(items, index, previous),
          );

          let item = value;
          if (!isMovedItem(coordinator, yArray, change, value)) {
            try {
              validateDeepForSharedState(value ?? null, state);
            } catch (err) {
              undoArraySet(coordinator, arrProxy, index, previous, change.gap);
              change.gap = undefined;
              throw err;
            }
            item = copyIntoState(coordinator, value);
          }

          change.gap = trackArrayGap(change.gap, items, index, previous);
          if (item !== value) {
            replacement = item;
            arrProxy[index] = item;
          }
        } else if (isRawDeleteArrayOp(op)) {
          const index = normalizeIndex(op[1][0]);
          const change = coordinator.enqueueArrayChange(yArray, () =>
            itemsBefore(items, index, op[2]),
          );
          change.gap = undefined;
        } else if (isRawArrayLengthOp(op)) {
          const [, , length, previousLength] = op;
          const change = coordinator.enqueueArrayChange(yArray, () => [
            ...items,
            ...itemsCutOff(state, yArray, items, previousLength - length),
          ]);
          change.gap = undefined;
        }
      }
    },
    true,
  );
}

/**
 * Whether this is the write with which a controller takes the place of an assigned object. The
 * controller itself caused it, so there is nothing left to do.
 */
function isReplacementBy(controller: unknown, ops: unknown[]): boolean {
  const [op] = ops as RawValtioOperation[];
  return controller !== undefined && op?.[2] === controller;
}

/**
 * Whether the list already held this item before it was changed. Then the item only gets another
 * place, and it is known to be valid. An item from elsewhere is checked, because this list could be
 * somewhere inside it.
 */
function isMovedItem(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
  change: PendingArrayChange,
  value: unknown,
): boolean {
  const yValue = coordinator.state.valtioProxyToYType.get(value as object);
  if (yValue) return yValue.parent === yArray && isInDocument(yValue);
  // Plain JSON from another Yjs client has a Valtio proxy, but no controller.
  if (getVersion(value) === undefined) return false;
  change.baseItems ??= new Set(change.base);
  return change.baseItems.has(value);
}

// Subscribe to a Valtio object proxy and translate top-level key operations
// into minimal Y.Map operations. Nested edits are handled by nested controllers.
// Valtio -> Yjs (map):
// - Only handle direct children (path.length === 1). No nested routing here: a child has its own
//   controller, whose subscription translates nested edits.
// - Replace assigned objects by controllers right away (see copyIntoState).
function attachValtioMapSubscription(
  coordinator: ValtioYjsCoordinator,
  objProxy: Record<string, unknown>,
): () => void {
  const { state } = coordinator;
  let replacement: unknown;

  return subscribe(
    objProxy,
    (ops: unknown[]) => {
      if (isReplacementBy(replacement, ops)) {
        replacement = undefined;
        return;
      }
      if (state.isReconciling || state.isDisposed) return;

      // Filter out operations on internal properties
      // 1. Filter out nested Y.js internal property changes (path.length > 1)
      // 2. Filter out valtio-y internal properties (__valtio_yjs_*)
      const filteredOps = filterMapOperations(ops);

      if (filteredOps.length === 0) {
        // All ops were filtered out (all were nested Y.js internal changes)
        return;
      }

      coordinator.logger.debug("[controller][map] ops (filtered)", () =>
        safeStringify(filteredOps),
      );

      // Phase 1: Planning - categorize operations
      const { sets, deletes } = planMapOps(filteredOps);
      try {
        // Validate synchronously before enqueuing (deep validation to catch nested issues)
        for (const value of sets.values()) {
          validateDeepForSharedState(value ?? null, state);
        }
      } catch (err) {
        // Rollback local proxy to previous values using ops metadata
        rollbackMapChanges(
          coordinator,
          objProxy,
          filteredOps as RawValtioOperation[],
        );
        throw err;
      }

      // Phase 2: Scheduling - enqueue planned operations
      const yMap = state.valtioProxyToYType.get(objProxy) as Y.Map<unknown>;
      for (const key of deletes) {
        coordinator.enqueueMapDelete(yMap, key);
      }
      for (const [key, value] of sets) {
        const own = copyIntoState(coordinator, value);
        coordinator.enqueueMapSet(yMap, key, own);
        if (own !== value) {
          replacement = own;
          objProxy[key] = own;
        }
      }
    },
    true,
  );
}

// Helper: Process Y.Map entries and convert them for the initial proxy
function processYMapEntries(
  coordinator: ValtioYjsCoordinator,
  yMap: Y.Map<unknown>,
  doc: Y.Doc,
): Record<string, unknown> {
  const initialObj: Record<string, unknown> = {};

  for (const [key, value] of yMap.entries()) {
    if (isYSharedContainer(value)) {
      // Containers: create controller proxy recursively
      initialObj[key] = getOrCreateValtioProxy(coordinator, value, doc);
    } else {
      // Primitives: store as-is
      initialObj[key] = value;
    }
  }

  return initialObj;
}

// Create (or reuse from cache) a Valtio proxy that mirrors a Y.Map.
// Nested Y types are recursively materialized via getOrCreateValtioProxy.
function getOrCreateValtioProxyForYMap(
  coordinator: ValtioYjsCoordinator,
  yMap: Y.Map<unknown>,
  doc: Y.Doc,
): object {
  const existing = coordinator.state.yTypeToValtioProxy.get(yMap);
  if (existing) return existing;

  return createController(
    coordinator,
    yMap,
    processYMapEntries(coordinator, yMap, doc),
  );
}

// Helper: Process Y.Array items and convert them for the initial proxy
function processYArrayItems(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
  doc: Y.Doc,
): unknown[] {
  return yArray.toArray().map((value) => {
    if (isYSharedContainer(value)) {
      // Containers: create controller proxy recursively
      return getOrCreateValtioProxy(coordinator, value, doc);
    } else {
      // Primitives: store as-is
      return value;
    }
  });
}

function getOrCreateValtioProxyForYArray(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
  doc: Y.Doc,
): unknown[] {
  const existing = coordinator.state.yTypeToValtioProxy.get(yArray) as
    | unknown[]
    | undefined;
  if (existing) return existing;

  return createController(
    coordinator,
    yArray,
    processYArrayItems(coordinator, yArray, doc),
  );
}

export function getValtioProxyForYType(
  coordinator: ValtioYjsCoordinator,
  yType: YSharedContainer,
): object | undefined {
  return coordinator.state.yTypeToValtioProxy.get(yType);
}

export function getYTypeForValtioProxy(
  coordinator: ValtioYjsCoordinator,
  obj: object,
): YSharedContainer | undefined {
  return coordinator.state.valtioProxyToYType.get(obj);
}

/**
 * The main router. It takes any Yjs shared type and returns the
 * appropriate Valtio proxy controller for it, creating it if it doesn't exist.
 */
export function getOrCreateValtioProxy(
  coordinator: ValtioYjsCoordinator,
  yType: YSharedContainer,
  doc: Y.Doc,
): object {
  if (isYMap(yType)) {
    return getOrCreateValtioProxyForYMap(coordinator, yType, doc);
  }
  // TypeScript exhaustiveness check: YSharedContainer = Y.Map | Y.Array
  return getOrCreateValtioProxyForYArray(coordinator, yType, doc);
}

/** Returns what stands for a value of the document in the state. */
export function toStateValue(
  coordinator: ValtioYjsCoordinator,
  yValue: unknown,
  doc: Y.Doc,
): unknown {
  if (isYSharedContainer(yValue)) {
    return getOrCreateValtioProxy(coordinator, yValue, doc);
  }
  // Plain JSON written by another Yjs client. Valtio returns the proxy it already has for it.
  if (Array.isArray(yValue) || isPlainObject(yValue)) return proxy(yValue);
  return yValue;
}
