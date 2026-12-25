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

const { proxy, subscribe } = valtioVanilla;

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
  isPlainObject,
  isRawArrayLengthOp,
  isRawDeleteArrayOp,
  isRawSetArrayOp,
  type RawValtioOperation,
} from "../core/types";
import { itemsCutOff } from "../scheduling/array-apply";
import { normalizeIndex } from "../utils/index-utils";
import { unwrapProxy } from "../utils/unwrap-proxy";
import {
  createUpgradeChildCallback,
  filterMapOperations,
  itemsBefore,
  rollbackMapChanges,
  trackArrayGap,
  undoArraySet,
} from "./controller-helpers";

// Subscribe to a Valtio array proxy and note when the list itself changes.
// Valtio -> Yjs (array):
// - New items are validated here, so that an invalid one is rejected where it is assigned.
// - What changed is worked out when the change is written (see applyArrayChanges).
// - Nested edits are handled by the nested controller's own subscription.
function attachValtioArraySubscription(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
  arrProxy: unknown[],
): () => void {
  const items = unwrapProxy(arrProxy);
  const unsubscribe = subscribe(
    arrProxy,
    (ops: unknown[]) => {
      if (coordinator.state.isReconciling) return;

      coordinator.logger.debug("[controller][array] ops", () =>
        safeStringify(ops),
      );

      for (const op of ops) {
        if (isRawSetArrayOp(op)) {
          const index = normalizeIndex(op[1][0]);
          validateNewItem(coordinator, yArray, arrProxy, index, op[2], op[3]);
          const change = coordinator.enqueueArrayChange(yArray, () =>
            itemsBefore(items, index, op[3]),
          );
          change.gap = trackArrayGap(change.gap, items, index, op[3]);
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
            ...itemsCutOff(
              coordinator.state,
              yArray,
              items,
              previousLength - length,
            ),
          ]);
          change.gap = undefined;
        }
      }
    },
    true,
  );
  return unsubscribe;
}

function validateNewItem(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
  arrProxy: unknown[],
  index: number,
  value: unknown,
  previous: unknown,
): void {
  // Moving items around writes the ones that the list already holds, and those are known to be
  // valid. An item from elsewhere is checked, because this list could be somewhere inside it.
  const yValue = coordinator.state.valtioProxyToYType.get(value as object);
  if (yValue?.parent === yArray) return;
  try {
    validateDeepForSharedState(value === undefined ? null : value);
  } catch (err) {
    const change = coordinator.getPendingArrayChange(yArray);
    undoArraySet(coordinator, arrProxy, index, previous, change?.gap);
    if (change) change.gap = undefined;
    throw err;
  }
}

// Subscribe to a Valtio object proxy and translate top-level key operations
// into minimal Y.Map operations. Nested edits are handled by nested controllers.
// Valtio -> Yjs (map):
// - Only handle direct children (path.length === 1). No nested routing here; once
//   a child is upgraded to a controller, its own subscription translates nested edits.
// - Eagerly upgrade assigned plain objects/arrays into Y types and replace the plain
//   values with controller proxies under a reconciliation lock to avoid loops.
function attachValtioMapSubscription(
  coordinator: ValtioYjsCoordinator,
  yMap: Y.Map<unknown>,
  objProxy: Record<string, unknown>,
  doc: Y.Doc,
): () => void {
  const unsubscribe = subscribe(
    objProxy,
    (ops: unknown[]) => {
      if (coordinator.state.isReconciling) return;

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

      // Wrap planning + enqueue in try/catch to rollback local proxy on validation failure
      try {
        // Phase 1: Planning - categorize operations
        const { sets, deletes } = planMapOps(filteredOps);

        // Phase 2: Scheduling - enqueue planned operations
        for (const [key, value] of sets) {
          const normalized = value === undefined ? null : value;
          // Validate synchronously before enqueuing (deep validation to catch nested issues)
          validateDeepForSharedState(normalized);
          coordinator.enqueueMapSet(
            yMap,
            key,
            normalized, // Normalize undefined→null defensively
            createUpgradeChildCallback(
              coordinator,
              objProxy,
              key,
              doc,
              getOrCreateValtioProxy,
            ),
          );
        }

        for (const key of deletes) {
          coordinator.enqueueMapDelete(yMap, key);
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
    },
    true,
  );
  return unsubscribe;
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

  const initialObj = processYMapEntries(coordinator, yMap, doc);

  // Create the proxy with regular properties
  const objProxy = proxy(initialObj) as Record<string, unknown>;

  coordinator.state.yTypeToValtioProxy.set(yMap, objProxy);
  coordinator.state.yTypeToWrittenItem.delete(yMap);
  coordinator.state.valtioProxyToYType.set(objProxy, yMap);

  const unsubscribe = attachValtioMapSubscription(
    coordinator,
    yMap,
    objProxy,
    doc,
  );
  coordinator.registerSubscription(yMap, unsubscribe);

  return objProxy;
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

  const initialItems = processYArrayItems(coordinator, yArray, doc);
  const arrProxy = proxy(initialItems);

  coordinator.state.yTypeToValtioProxy.set(yArray, arrProxy);
  coordinator.state.yTypeToWrittenItem.delete(yArray);
  coordinator.state.valtioProxyToYType.set(arrProxy, yArray);
  const unsubscribe = attachValtioArraySubscription(
    coordinator,
    yArray,
    arrProxy,
  );
  coordinator.registerSubscription(yArray, unsubscribe);
  return arrProxy;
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
