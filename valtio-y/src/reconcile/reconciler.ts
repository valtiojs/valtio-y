import type * as Y from "yjs";
import { getValtioProxyForYType, toStateValue } from "../bridge/valtio-bridge";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import type { AnySharedType } from "../core/synchronization-state";
import { isYMap } from "../core/guards";
import { isInDocument } from "../core/types";
import { ValtioYReconciliationError } from "../core/errors";
import { readItems } from "../utils/read-items";

// Reconciler layer
//
// Responsibility:
// - Bring controllers in line with their Y types, under a lock that keeps these changes from being
//   written back to Yjs.
// - Touch only the container that changed, not what is nested in it. A nested container that is new
//   gets a controller with its whole content, and Yjs reports later changes in it separately.

/**
 * Brings the controller of a container in line with it.
 *
 * @param keys - For a Y.Map, the keys that can have changed, or all if left out
 */
export function reconcileContainer(
  coordinator: ValtioYjsCoordinator,
  container: AnySharedType,
  keys?: Iterable<string>,
): void {
  if (isYMap(container)) reconcileValtioMap(coordinator, container, keys);
  else reconcileValtioArray(coordinator, container);
}

/**
 * Brings the controller of a Y.Map in line with it.
 *
 * @param keys - The keys that can have changed, or all if left out
 */
export function reconcileValtioMap(
  coordinator: ValtioYjsCoordinator,
  yMap: Y.Map<unknown>,
  keys?: Iterable<string>,
): void {
  const valtioProxy = getValtioProxyForYType(coordinator, yMap) as
    | Record<string, unknown>
    | undefined;
  // An object that was removed keeps its content, because the app can still put it back.
  if (!valtioProxy || !isInDocument(yMap)) return;

  try {
    const allKeys = keys ?? [...yMap.keys(), ...Object.keys(valtioProxy)];
    for (const key of new Set(allKeys)) {
      // A local change that is not written yet must not be overwritten.
      if (coordinator.hasPendingMapChange(yMap, key)) continue;

      const exists = Object.hasOwn(valtioProxy, key);
      if (!yMap.has(key)) {
        if (!exists) continue;
        coordinator.logger.debug("[reconcile] delete key", key);
        coordinator.withReconcilingLock(valtioProxy, () => {
          delete valtioProxy[key];
        });
        continue;
      }

      const value = toStateValue(coordinator, yMap.get(key));
      if (exists && valtioProxy[key] === value) continue;
      coordinator.logger.debug("[reconcile] set key", key);
      coordinator.withReconcilingLock(valtioProxy, () => {
        valtioProxy[key] = value;
      });
    }
  } catch (err) {
    coordinator.logger.error("[reconcile] Failed to reconcile map", {
      error: err,
      yKeys: Array.from(yMap.keys()),
    });
    throw new ValtioYReconciliationError(
      "Failed to reconcile map structure",
      "map",
      err,
    );
  }
}

/**
 * Brings the controller of a Y.Array in line with it.
 *
 * The lists are compared, instead of repeating the changes that Yjs reports. Their positions are only
 * right if nothing has changed since, and an `observe` handler of the app can have changed the list
 * once more by now.
 */
export function reconcileValtioArray(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
): void {
  const valtioProxy = getValtioProxyForYType(coordinator, yArray) as
    | unknown[]
    | undefined;
  // A list that was removed keeps its items, because the app can still put it back.
  if (!valtioProxy || !isInDocument(yArray)) return;
  // Local changes that are not written yet must not be overwritten. Writing them merges both sides
  // and brings the list up to date.
  if (coordinator.getPendingArrayChange(yArray)) return;

  try {
    const items = yArray
      .toArray()
      .map((item) => toStateValue(coordinator, item));

    const local = readItems(valtioProxy);

    // Only what lies between the first and the last difference is replaced.
    let start = 0;
    let end = items.length;
    let localEnd = local.length;
    while (start < end && start < localEnd && items[start] === local[start]) {
      start++;
    }
    while (
      end > start &&
      localEnd > start &&
      items[end - 1] === local[localEnd - 1]
    ) {
      end--;
      localEnd--;
    }
    if (start === end && start === localEnd) return;

    coordinator.logger.debug("[reconcile] list", { start, end, localEnd });
    coordinator.withReconcilingLock(valtioProxy, () => {
      valtioProxy.splice(start, localEnd - start, ...items.slice(start, end));
    });
  } catch (err) {
    coordinator.logger.error("[reconcile] Failed to reconcile array", {
      error: err,
      yLength: yArray.length,
      valtioLength: valtioProxy.length,
    });
    throw new ValtioYReconciliationError(
      "Failed to reconcile array structure",
      "array",
      err,
    );
  }
}
