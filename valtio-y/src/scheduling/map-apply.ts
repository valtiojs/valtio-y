import * as Y from "yjs";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import type { AnySharedType } from "../core/synchronization-state";
import { controllerValueToYType } from "../core/converter";
import { isYSharedContainer } from "../core/guards";
import { getYItemId, isInDocument } from "../core/types";
import type { Logger } from "../core/logger";
import type { PostTransactionQueue } from "./post-transaction-queue";
import { forEachIsolated } from "../utils/for-each-isolated";

// Apply pending map deletes (keys) first for determinism
export function applyMapDeletes(
  mapDeletes: Map<Y.Map<unknown>, Set<string>>,
  log: Logger,
): void {
  for (const [yMap, keys] of mapDeletes) {
    if (!isInDocument(yMap)) continue;
    log.debug("Applying Map Deletes:", {
      targetId: getYItemId(yMap),
      keys: Array.from(keys),
    });
    for (const key of keys) {
      if (yMap.has(key)) yMap.delete(key);
    }
  }
}

// Apply pending map sets
export function applyMapSets(
  mapSets: Map<Y.Map<unknown>, Map<string, unknown>>,
  newTypes: AnySharedType[],
  postQueue: PostTransactionQueue,
  coordinator: ValtioYjsCoordinator,
  withReconcilingLock: (fn: () => void) => void,
): void {
  forEachIsolated(mapSets, ([yMap, values]) => {
    if (!isInDocument(yMap)) return;
    coordinator.logger.trace("[mapApply] batch", {
      targetId: getYItemId(yMap),
      keys: Array.from(values.keys()),
    });
    forEachIsolated(values, ([key, value]) => {
      try {
        // Convert the plain value to Y type during apply phase
        const yValue = controllerValueToYType(
          value,
          coordinator.state,
          coordinator.logger,
        );
        coordinator.logger.trace("[mapApply] map.set", { key });
        yMap.set(key, yValue);
        if (isYSharedContainer(yValue)) newTypes.push(yValue);
      } catch (err) {
        // This takes the value back from the local object.
        coordinator.requestMapStructuralFinalize(
          yMap,
          postQueue,
          withReconcilingLock,
        );
        throw err;
      }
    });
  });
}
