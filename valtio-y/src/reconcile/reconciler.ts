import * as Y from "yjs";
import {
  getOrCreateValtioProxy,
  getValtioProxyForYType,
  toStateValue,
} from "../bridge/valtio-bridge";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import { isYSharedContainer, isYArray, isYMap } from "../core/guards";
import { isInDocument, yTypeToJSON } from "../core/types";
import { ValtioYReconciliationError } from "../core/errors";
import { unwrapProxy } from "../utils/unwrap-proxy";

// Reconciler layer
//
// Responsibility:
// - Apply Yjs -> Valtio updates in a structural way, ensuring the Valtio
//   proxies exist (materialized) and match the Y tree shape.
// - No deepEqual. Only add missing keys, remove extra keys, and create
//   nested controllers for Y types as needed.
// - Uses withReconcilingLock to avoid reflecting these changes back
//   to Yjs.
/**
 * Reconciles the structure of a Valtio proxy to match its underlying Y.Map.
 * It creates/deletes properties on the proxy to ensure the "scaffolding" is correct.
 *
 * @param coordinator - Coordinator instance containing state and logger
 * @param yMap - The Y.Map to reconcile
 * @param doc - The Y.Doc containing the map
 * @param withReconcilingLock - Function to execute code while holding the reconciling lock
 */
export function reconcileValtioMap(
  coordinator: ValtioYjsCoordinator,
  yMap: Y.Map<unknown>,
  doc: Y.Doc,
  withReconcilingLock: (fn: () => void) => void = (fn) => fn(),
): void {
  const valtioProxy = getValtioProxyForYType(coordinator, yMap) as
    | Record<string, unknown>
    | undefined;
  if (!valtioProxy) {
    // This map hasn't been materialized yet, so there's nothing to reconcile.
    coordinator.logger.debug("reconcileValtioMap skipped (no proxy)");
    return;
  }
  if (!isInDocument(yMap)) return;

  withReconcilingLock(() => {
    try {
      coordinator.logger.debug("reconcileValtioMap start", () => ({
        yKeys: Array.from(yMap.keys()),
        valtioKeys: Object.keys(valtioProxy),
        yJson: yTypeToJSON(yMap),
      }));
      const yKeys = new Set(Array.from(yMap.keys()).map((k) => String(k)));
      const valtioKeys = new Set(Object.keys(valtioProxy));
      const allKeys = new Set<string>([...yKeys, ...valtioKeys]);

      for (const key of allKeys) {
        // A local change that is not written yet must not be overwritten.
        if (coordinator.hasPendingMapChange(yMap, key)) continue;

        const inY = yKeys.has(key);
        const inValtio = valtioKeys.has(key);

        if (inY && !inValtio) {
          const yValue = yMap.get(key);
          if (isYSharedContainer(yValue)) {
            coordinator.logger.debug("[ADD] create controller", key);
            valtioProxy[key] = getOrCreateValtioProxy(coordinator, yValue, doc);
            if (isYMap(yValue)) {
              coordinator.logger.debug("[RECONCILE-CHILD] map", key);
              reconcileValtioMap(
                coordinator,
                yValue as Y.Map<unknown>,
                doc,
                withReconcilingLock,
              );
            } else if (isYArray(yValue)) {
              coordinator.logger.debug("[RECONCILE-CHILD] array", key);
              reconcileValtioArray(
                coordinator,
                yValue as Y.Array<unknown>,
                doc,
                withReconcilingLock,
              );
            }
          } else {
            coordinator.logger.debug("[ADD] set primitive", key);
            valtioProxy[key] = yValue;
          }
          continue;
        }

        if (!inY && inValtio) {
          coordinator.logger.debug("[DELETE] remove key", key);
          delete valtioProxy[key];
          continue;
        }

        if (inY && inValtio) {
          const yValue = yMap.get(key);
          const current = valtioProxy[key];
          if (isYSharedContainer(yValue)) {
            const desired = getOrCreateValtioProxy(coordinator, yValue, doc);
            if (current !== desired) {
              coordinator.logger.debug("[REPLACE] replace controller", key);
              valtioProxy[key] = desired;
            }
            if (isYMap(yValue)) {
              coordinator.logger.debug("[RECONCILE-CHILD] map", key);
              reconcileValtioMap(
                coordinator,
                yValue as Y.Map<unknown>,
                doc,
                withReconcilingLock,
              );
            } else if (isYArray(yValue)) {
              coordinator.logger.debug("[RECONCILE-CHILD] array", key);
              reconcileValtioArray(
                coordinator,
                yValue as Y.Array<unknown>,
                doc,
                withReconcilingLock,
              );
            }
          } else if (current !== yValue) {
            coordinator.logger.debug("[UPDATE] primitive", key);
            valtioProxy[key] = yValue;
          }
        }
      }
      coordinator.logger.debug("reconcileValtioMap end", () => ({
        valtioKeys: Object.keys(valtioProxy),
      }));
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
  });
}

/**
 * Whether the local list has to follow the document. It must not be overwritten while it has changes
 * that are not written yet: writing them merges both sides and brings the list up to date. And a
 * list that was removed keeps its items, because the app can still put it back.
 */
function followsDocument(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
): boolean {
  return isInDocument(yArray) && !coordinator.getPendingArrayChange(yArray);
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
  doc: Y.Doc,
  withReconcilingLock: (fn: () => void) => void = (fn) => fn(),
): void {
  const valtioProxy = getValtioProxyForYType(coordinator, yArray) as
    | unknown[]
    | undefined;
  if (!valtioProxy || !followsDocument(coordinator, yArray)) return;

  withReconcilingLock(() => {
    try {
      const items = yArray
        .toArray()
        .map((item) => toStateValue(coordinator, item, doc));
      const local = unwrapProxy(valtioProxy);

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
      valtioProxy.splice(start, localEnd - start, ...items.slice(start, end));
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
  });
}
