import * as Y from "yjs";
import { proxy } from "valtio/vanilla";
import type { PendingArrayChange } from "./batch-types";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import type {
  AnySharedType,
  SynchronizationState,
} from "../core/synchronization-state";
import { controllerValueToYType } from "../core/converter";
import { isYSharedContainer } from "../core/guards";
import { isInDocument, isPlainObject } from "../core/types";
import type { PostTransactionQueue } from "./post-transaction-queue";
import { repeatChanges } from "./match-items";

/**
 * Writes the local changes of each list to its Y.Array.
 *
 * Valtio reports a list change as writes to indexes: removing the first item arrives as a write to
 * every index. Replaying those would delete and recreate all later items in Yjs, which discards what
 * other users are doing to them. So the list is compared with what it held before the change, and
 * only the items that were really added or removed are touched.
 */
export function applyArrayChanges(
  coordinator: ValtioYjsCoordinator,
  changes: Map<Y.Array<unknown>, PendingArrayChange>,
  newTypes: AnySharedType[],
  postQueue: PostTransactionQueue,
  withReconcilingLock: (fn: () => void) => void,
): void {
  for (const [yArray, { base }] of changes) {
    const items = coordinator.state.yTypeToValtioProxy.get(yArray);
    // The list can be gone, removed by someone else or earlier in this transaction. And changes to a
    // new list need nothing here, because it is written with what it holds by then.
    if (!Array.isArray(items) || !isInDocument(yArray)) continue;

    applyItems(coordinator, yArray, base, items, newTypes);
    coordinator.requestArrayStructuralFinalize(
      yArray,
      postQueue,
      withReconcilingLock,
    );
  }
}

function applyItems(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
  before: readonly unknown[],
  items: readonly unknown[],
  newTypes: AnySharedType[],
): void {
  const { state, logger } = coordinator;
  // This filter only skips holes, so `delete list[i]` removes the item.
  const local = items.filter(() => true);

  // Someone else's change can have reached the Y.Array after the local one was made.
  repeatChanges(before, local, toLocalItems(state, yArray), {
    delete: (position, count) => yArray.delete(position, count),
    insert: (position, start, end) => {
      const added = local
        .slice(start, end)
        .map((item) => controllerValueToYType(item, state, logger));
      yArray.insert(position, added);
      for (const yItem of added) {
        if (isYSharedContainer(yItem)) newTypes.push(yItem);
      }
    },
  });
}

/** The items of a Y.Array, each as the value that stands for it in the local list. */
export function toLocalItems(
  state: SynchronizationState,
  yArray: Y.Array<unknown>,
): unknown[] {
  return yArray.toArray().map((item) => {
    if (isYSharedContainer(item)) {
      return (
        state.yTypeToValtioProxy.get(item) ??
        state.yTypeToWrittenValue.get(item) ??
        item
      );
    }
    // Plain JSON written by another Yjs client. Valtio returns the proxy it already has for it.
    if (Array.isArray(item) || isPlainObject(item)) return proxy(item);
    return item;
  });
}
