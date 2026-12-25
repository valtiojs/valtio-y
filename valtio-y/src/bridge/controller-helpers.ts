import type * as Y from "yjs";
import type { ArrayGap } from "../scheduling/batch-types";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import { isYSharedContainer } from "../core/guards";
import type { YSharedContainer } from "../core/yjs-types";
import {
  getContainerValue,
  setContainerValue,
  isRawSetMapOp,
  type RawValtioOperation,
} from "../core/types";

export type CreateControllerFn = (
  coordinator: ValtioYjsCoordinator,
  yValue: YSharedContainer,
  doc: Y.Doc,
) => unknown;

/**
 * Returns a callback that upgrades a child value to a controller when the
 * scheduler applies the mutation and hands us the final Yjs value.
 */
export function createUpgradeChildCallback(
  coordinator: ValtioYjsCoordinator,
  container: Record<string, unknown> | unknown[],
  key: string | number,
  doc: Y.Doc,
  createController: CreateControllerFn,
): (yValue: unknown) => void {
  return (yValue: unknown) => {
    if (!isYSharedContainer(yValue)) return;

    const current = getContainerValue(container, key);
    const underlyingYType =
      current && typeof current === "object"
        ? coordinator.state.valtioProxyToYType.get(current as object)
        : undefined;
    if (underlyingYType) return;

    const newController = createController(
      coordinator,
      yValue as YSharedContainer,
      doc,
    );
    coordinator.withReconcilingLock(() => {
      setContainerValue(container, key, newController);
    });
  };
}

/**
 * Filter out nested operations from Valtio map operations, returning only top-level changes.
 */
export function filterMapOperations(ops: unknown[]): unknown[] {
  return ops.filter((op) => {
    const rawOp = op as RawValtioOperation;
    if (isRawSetMapOp(rawOp)) {
      const path = rawOp[1] as (string | number)[];
      if (path.length !== 1) {
        return false;
      }
    }
    return true;
  });
}

/** What a list held before the item at `index` was written or deleted. */
export function itemsBefore(
  items: readonly unknown[],
  index: number,
  previous: unknown,
): unknown[] {
  // Without a previous item, the write added a place at the end.
  if (previous === undefined) {
    return items.slice(0, lastFilledIndex(items, index - 1) + 1);
  }
  const before = items.slice();
  before[index] = previous;
  return before;
}

/**
 * JavaScript inserts into a list by first moving the later items to the right, the last one first,
 * and then writing the new items from left to right. An invalid new item stops that halfway, so
 * this keeps track of the slots that were opened until the last of them is filled.
 */
export function trackArrayGap(
  gap: ArrayGap | undefined,
  items: readonly unknown[],
  index: number,
  previous: unknown,
): ArrayGap | undefined {
  if (gap) {
    const { start, size, next } = gap;
    const last = start + size - 1;
    if (next === undefined) {
      const isMove = index === last && items[index] === items[start - 1];
      if (isMove && start > 0) return { start: start - 1, size };
    }
    // The first new item can replace an old one to the left of the gap, as in `splice(0, 1, a, b)`.
    if (index < last && (next === undefined || index === next)) {
      return { start, size, next: index + 1 };
    }
  }
  // The first step of an insert copies the last item to a place past the end.
  if (previous !== undefined) return undefined;
  const last = lastFilledIndex(items, index - 1);
  return last !== -1 && items[last] === items[index]
    ? { start: last, size: index - last }
    : undefined;
}

/**
 * Take back a rejected write to a list, together with the unfinished insert it belongs to.
 * Other changes made in the same tick stay.
 */
export function undoArraySet(
  coordinator: ValtioYjsCoordinator,
  items: unknown[],
  index: number,
  previous: unknown,
  gap: ArrayGap | undefined,
): void {
  coordinator.withReconcilingLock(() => {
    const isInsert = gap !== undefined && index < gap.start + gap.size;
    if (!isInsert || index < gap.start) {
      if (previous === undefined) delete items[index];
      else items[index] = previous;
    }
    if (isInsert) items.splice(gap.start, gap.size);
    // Leave no empty slots at the end.
    items.splice(lastFilledIndex(items, items.length - 1) + 1);
  });
}

function lastFilledIndex(items: readonly unknown[], from: number): number {
  let index = from;
  while (index >= 0 && !(index in items)) index--;
  return index;
}

/**
 * Roll back map proxy changes using the provided operations metadata.
 */
export function rollbackMapChanges(
  coordinator: ValtioYjsCoordinator,
  objProxy: Record<string, unknown>,
  ops: RawValtioOperation[],
): void {
  coordinator.withReconcilingLock(() => {
    for (const op of ops) {
      if (isRawSetMapOp(op)) {
        const key = op[1][0];
        const prev = op[3];
        if (prev === undefined) {
          delete objProxy[key];
        } else {
          objProxy[key] = prev;
        }
      }
    }
  });
}
