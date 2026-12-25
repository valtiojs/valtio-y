// Synchronizer layer
//
// Responsibility:
// - Listen to Yjs deep events and trigger reconciliation.
// - Ignore transactions with our origin (VALTIO_Y_ORIGIN) to prevent loops.
// - For each deep event, walk up to the nearest materialized ancestor and
//   reconcile that container to support lazy materialization.
import * as Y from "yjs";
import { VALTIO_Y_ORIGIN } from "./core/constants";
import {
  reconcileValtioMap,
  reconcileValtioArray,
} from "./reconcile/reconciler";
import type { YSharedContainer } from "./core/yjs-types";
import type { ValtioYjsCoordinator } from "./core/coordinator";
import { getValtioProxyForYType } from "./bridge/valtio-bridge";
import { isYArray, isYMap, isYSharedContainer } from "./core/guards";
// Synchronization strategy
//
// We use `observeDeep` on the chosen root container to detect any changes below.
// For each event, we determine the nearest materialized ancestor (boundary)
// and reconcile only that ancestor. This ensures correctness and performance.

/**
 * Sets up a one-way listener from Yjs to Valtio.
 * On remote changes, it notifies the correct controller proxy to trigger UI updates.
 * @returns A dispose function to clean up the listener.
 */
export function setupSyncListener(
  coordinator: ValtioYjsCoordinator,
  doc: Y.Doc,
  yRoot: Y.Map<unknown> | Y.Array<unknown>,
): () => void {
  const handleDeep = (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => {
    if (transaction.origin === VALTIO_Y_ORIGIN) {
      return;
    }
    coordinator.logger.debug("[sync] deep", {
      events: events.map((e) => ({
        target: e.target.constructor.name,
        path: (e.path ?? []).slice(),
        isArray: isYArray(e.target),
        isMap: isYMap(e.target),
      })),
    });
    const boundaries = new Set<YSharedContainer>();
    for (const event of events) {
      let boundary: YSharedContainer | null = isYSharedContainer(event.target)
        ? (event.target as YSharedContainer)
        : null;
      while (boundary && !getValtioProxyForYType(coordinator, boundary)) {
        const parent = boundary.parent as
          | Y.AbstractType<unknown>
          | Y.Doc
          | null;
        boundary =
          parent && isYSharedContainer(parent)
            ? (parent as YSharedContainer)
            : null;
      }
      boundaries.add(boundary ?? yRoot);
    }
    // Yjs reports parents before their children.
    for (const container of boundaries) {
      if (isYMap(container)) {
        reconcileValtioMap(coordinator, container, doc, (fn) =>
          coordinator.withReconcilingLock(fn),
        );
      } else if (isYArray(container)) {
        reconcileValtioArray(coordinator, container, doc, (fn) =>
          coordinator.withReconcilingLock(fn),
        );
      }
      // Note: If collaborative text/XML support returns in the future,
      // those Y.js leaf types remain non-container values and don't need reconciliation here.
    }
  };

  yRoot.observeDeep(handleDeep);

  return () => {
    yRoot.unobserveDeep(handleDeep);
  };
}
