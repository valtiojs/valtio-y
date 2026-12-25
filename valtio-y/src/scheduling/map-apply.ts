import * as Y from "yjs";
import type { PendingMapEntry } from "./batch-types";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import { plainObjectToYType } from "../core/converter";
import { isDeleted } from "../core/types";
import type { PostTransactionQueue } from "./post-transaction-queue";
import type { Logger } from "../core/logger";
import { forEachIsolated } from "../utils/for-each-isolated";

// Apply pending map deletes (keys) first for determinism
export function applyMapDeletes(
  mapDeletes: Map<Y.Map<unknown>, Set<string>>,
  log: Logger,
): void {
  for (const [yMap, keys] of mapDeletes) {
    if (isDeleted(yMap)) continue;
    log.debug("Applying Map Deletes:", {
      targetId: (
        yMap as unknown as { _item?: { id?: { toString?: () => string } } }
      )._item?.id?.toString?.(),
      keys: Array.from(keys),
    });
    for (const key of keys) {
      if (yMap.has(key)) yMap.delete(key);
    }
  }
}

// Apply pending map sets
export function applyMapSets(
  mapSets: Map<Y.Map<unknown>, Map<string, PendingMapEntry>>,
  postQueue: PostTransactionQueue,
  coordinator: ValtioYjsCoordinator,
  withReconcilingLock: (fn: () => void) => void,
): void {
  forEachIsolated(mapSets, ([yMap, keyToEntry]) => {
    if (isDeleted(yMap)) return;
    coordinator.logger.trace("[mapApply] batch", {
      targetId: (
        yMap as unknown as { _item?: { id?: { toString?: () => string } } }
      )._item?.id?.toString?.(),
      keys: Array.from(keyToEntry.keys()),
    });
    // Ensure the Valtio proxy is reconciled after setting values in the Y.Map. A value that cannot be
    // written is taken back by this.
    // If future work reintroduces Y.js leaf instances (Y.Text, Y.Xml*),
    // this keeps the proxy aligned with the concrete Y type rather than a stale reference.
    coordinator.requestMapStructuralFinalize(
      yMap,
      postQueue,
      withReconcilingLock,
    );
    forEachIsolated(keyToEntry, ([key, entry]) => {
      // Convert the plain value to Y type during apply phase
      const yValue = plainObjectToYType(
        entry.value,
        coordinator.state,
        coordinator.logger,
      );
      coordinator.logger.trace("[mapApply] map.set", { key });
      yMap.set(key, yValue);
      if (entry.after) {
        postQueue.enqueue(() => entry.after!(yValue));
      }
    });
  });
}
