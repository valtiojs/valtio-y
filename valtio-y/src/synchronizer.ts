// Synchronizer layer
//
// Responsibility:
// - Listen to Yjs deep events and bring the state in line with the document.
// - Ignore the transactions of this instance, because the state has their changes already.
import type * as Y from "yjs";
import { reconcileContainer } from "./reconcile/reconciler";
import type { YSharedContainer } from "./core/yjs-types";
import type { ValtioYjsCoordinator } from "./core/coordinator";
import { getValtioProxyForYType } from "./bridge/valtio-bridge";
import { isYMapEvent } from "./core/yjs-events";

/**
 * Sets up a one-way listener from Yjs to Valtio.
 * On remote changes, it notifies the correct controller proxy to trigger UI updates.
 * @returns A dispose function to clean up the listener.
 */
export function setupSyncListener(
  coordinator: ValtioYjsCoordinator,
  yRoot: YSharedContainer,
): () => void {
  const handleDeep = (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => {
    // Not checked by origin: other instances on this document use the same one, and so do apps that
    // want their own changes to be undoable.
    if (coordinator.isOwnTransaction(transaction)) return;
    coordinator.logger.debug("[sync] deep", () => ({
      events: events.map(({ path, target }) => ({
        target: target.constructor.name,
        path: path.slice(),
      })),
    }));

    // For a Y.Map the event says which keys to look at. No keys means all of them.
    const changes = new Map<YSharedContainer, Set<string> | undefined>();
    for (const event of events) {
      let container = event.target as YSharedContainer;
      // If it has no controller yet, the next container above that has one gets the missing ones.
      while (
        container !== yRoot &&
        !getValtioProxyForYType(coordinator, container)
      ) {
        container = container.parent as YSharedContainer;
      }
      const isTarget = container === event.target;
      // Yjs reports a container before what is nested in it, so this can replace the keys of one.
      changes.set(
        container,
        isTarget && isYMapEvent(event) ? event.keysChanged : undefined,
      );
    }
    for (const [container, keys] of changes) {
      reconcileContainer(coordinator, container, keys);
    }
  };

  yRoot.observeDeep(handleDeep);

  return () => {
    yRoot.unobserveDeep(handleDeep);
  };
}
