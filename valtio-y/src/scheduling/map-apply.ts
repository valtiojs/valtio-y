import * as Y from "yjs";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import type { AnySharedType } from "../core/synchronization-state";
import { controllerValueToYType } from "../core/converter";
import { isYSharedContainer } from "../core/guards";
import { getYItemId, isInDocument } from "../core/types";
import type { Logger } from "../core/logger";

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
  coordinator: ValtioYjsCoordinator,
): void {
  for (const [yMap, values] of mapSets) {
    if (!isInDocument(yMap)) continue;
    coordinator.logger.trace("[mapApply] batch", {
      targetId: getYItemId(yMap),
      keys: Array.from(values.keys()),
    });
    for (const [key, value] of values) {
      // Convert the plain value to Y type during apply phase
      const yValue = controllerValueToYType(
        value,
        coordinator.state,
        coordinator.logger,
      );
      coordinator.logger.trace("[mapApply] map.set", { key });
      yMap.set(key, yValue);
      if (isYSharedContainer(yValue)) newTypes.push(yValue);
    }
  }
}
