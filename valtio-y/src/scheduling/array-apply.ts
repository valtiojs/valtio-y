import * as Y from "yjs";
import { proxy } from "valtio/vanilla";
import type { PendingArrayChange } from "./batch-types";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import type { SynchronizationState } from "../core/synchronization-state";
import { plainObjectToYType } from "../core/converter";
import { isYSharedContainer } from "../core/guards";
import { isDeleted, isPlainObject } from "../core/types";
import type { PostTransactionQueue } from "./post-transaction-queue";
import { matchItems } from "./match-items";
import { forEachIsolated } from "../utils/for-each-isolated";
import { unwrapProxy } from "../utils/unwrap-proxy";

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
  postQueue: PostTransactionQueue,
  withReconcilingLock: (fn: () => void) => void,
): void {
  forEachIsolated(changes, ([yArray, { base }]) => {
    const items = coordinator.state.yTypeToValtioProxy.get(yArray);
    // The list itself can be gone: removed by someone else, or earlier in this transaction.
    if (!Array.isArray(items) || isDeleted(yArray)) return;

    // If the change cannot be written, this also takes it back from the local list.
    coordinator.requestArrayStructuralFinalize(
      yArray,
      postQueue,
      withReconcilingLock,
    );
    applyItems(coordinator, yArray, base, unwrapProxy(items));
  });
}

function applyItems(
  coordinator: ValtioYjsCoordinator,
  yArray: Y.Array<unknown>,
  before: readonly unknown[],
  items: readonly unknown[],
): void {
  const { state, logger } = coordinator;
  const local: unknown[] = [];
  // forEach skips holes, so `delete list[i]` removes the item.
  items.forEach((item) => local.push(item === undefined ? null : item));

  // Someone else's change can have reached the Y.Array after the local one was made. Both are
  // compared with what the list held before, so neither undoes the other.
  const inLocal = matchItems(before, local);
  const inDocument = matchItems(before, toLocalItems(state, yArray));

  const positionAfter = (index: number): number => {
    for (let i = index; i >= 0; i--) {
      if (inDocument[i] !== -1) return inDocument[i]! + 1;
    }
    return 0;
  };

  // New items are converted before anything is written. If that fails, the document stays as it is.
  const writes: (() => void)[] = [];

  // From the end to the start, so the positions still to come stay valid.
  let localEnd = local.length;
  let deleteFrom = 0;
  let deleteCount = 0;
  const flushDeletes = () => {
    const [position, count] = [deleteFrom, deleteCount];
    if (count > 0) writes.push(() => yArray.delete(position, count));
    deleteCount = 0;
  };
  for (let index = before.length - 1; index >= -1; index--) {
    const localIndex = index === -1 ? -1 : inLocal[index]!;

    if (index >= 0 && localIndex === -1) {
      const position = inDocument[index]!;
      if (position === -1) continue;
      if (position !== deleteFrom - 1) flushDeletes();
      deleteFrom = position;
      deleteCount++;
      continue;
    }

    // This item stays, or this is the start of the list: add what follows it locally.
    flushDeletes();
    if (localIndex + 1 < localEnd) {
      const added = local.slice(localIndex + 1, localEnd).map((item) => {
        const yItem = plainObjectToYType(item, state, logger);
        if (isYSharedContainer(yItem)) {
          state.yTypeToWrittenItem.set(yItem, item);
        }
        return yItem;
      });
      writes.push(() => yArray.insert(positionAfter(index), added));
    }
    localEnd = localIndex;
  }
  for (const write of writes) write();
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
        state.yTypeToWrittenItem.get(item) ??
        item
      );
    }
    // Plain JSON written by another Yjs client. Valtio returns the proxy it already has for it.
    if (Array.isArray(item) || isPlainObject(item)) return proxy(item);
    return item;
  });
}

/**
 * The items that a shorter length cut off from a local list. Valtio does not report them, so they are
 * looked up in the Y.Array.
 */
export function itemsCutOff(
  state: SynchronizationState,
  yArray: Y.Array<unknown>,
  kept: readonly unknown[],
  count: number,
): unknown[] {
  // Someone else's change can have reached the Y.Array, but not the list. A container without a
  // controller is new then. For other values, the last item that was kept tells where to look.
  const items = toLocalItems(state, yArray).filter(
    (item) => !isYSharedContainer(item),
  );
  const isCurrent = items.length === kept.length + count;
  const start = isCurrent
    ? kept.length
    : items.lastIndexOf(kept[kept.length - 1]) + 1;
  return items.slice(start, start + Math.max(count, 0));
}
