/**
 * Pairs up the items that two versions of a list have in common, without crossing pairs. Turning
 * `from` into `to` then only takes deleting the unpaired items of `from` and inserting the unpaired
 * items of `to`; every paired item can stay where it is.
 *
 * Items are compared by identity. An item that changed its place relative to the others is left
 * unpaired, and as many items as possible are paired around it.
 *
 * @returns for every index in `from`, the index of its partner in `to`, or -1
 */
export function matchItems(
  from: readonly unknown[],
  to: readonly unknown[],
): number[] {
  const partners = new Array<number>(from.length).fill(-1);

  // Most changes touch one place, so everything before and after it pairs up directly.
  let start = 0;
  let fromEnd = from.length;
  let toEnd = to.length;
  while (start < fromEnd && start < toEnd && from[start] === to[start]) {
    partners[start] = start;
    start++;
  }
  while (
    fromEnd > start &&
    toEnd > start &&
    from[fromEnd - 1] === to[toEnd - 1]
  ) {
    fromEnd--;
    toEnd--;
    partners[fromEnd] = toEnd;
  }
  if (start === fromEnd || start === toEnd) return partners;

  // In between, give every item the first equal item in `to` that is still free...
  const free = new Map<unknown, number[]>();
  for (let index = toEnd - 1; index >= start; index--) {
    const indexes = free.get(to[index]);
    if (indexes) indexes.push(index);
    else free.set(to[index], [index]);
  }
  const candidates: number[] = [];
  for (let index = start; index < fromEnd; index++) {
    candidates.push(free.get(from[index])?.pop() ?? -1);
  }

  // ...and keep the longest run of candidates that does not cross.
  for (const position of longestIncreasingRun(candidates)) {
    partners[start + position] = candidates[position]!;
  }
  return partners;
}

/** The version of a list that `repeatChanges` works on. */
export interface ListTarget {
  delete(position: number, count: number): void;
  /** Inserts the items of `after` from index `start` up to, but not including, `end`. */
  insert(position: number, start: number, end: number): void;
}

/**
 * Repeats the changes that turned `before` into `after` on another version of the same list. That
 * one holds `current` and can have changed since `before` as well. Neither side undoes the other:
 * only items from `before` are deleted, and new items go behind the neighbour they were added after.
 */
export function repeatChanges(
  before: readonly unknown[],
  after: readonly unknown[],
  current: readonly unknown[],
  target: ListTarget,
): void {
  const inAfter = matchItems(before, after);
  const inCurrent = matchItems(before, current);

  const positionBehind = (index: number): number => {
    for (let i = index; i >= 0; i--) {
      if (inCurrent[i] !== -1) return inCurrent[i]! + 1;
    }
    return 0;
  };

  // From the end to the start, so the positions still to come stay valid.
  let afterEnd = after.length;
  let deleteFrom = 0;
  let deleteCount = 0;
  const flushDeletes = () => {
    if (deleteCount > 0) target.delete(deleteFrom, deleteCount);
    deleteCount = 0;
  };
  for (let index = before.length - 1; index >= -1; index--) {
    const afterIndex = index === -1 ? -1 : inAfter[index]!;

    if (index >= 0 && afterIndex === -1) {
      const position = inCurrent[index]!;
      if (position === -1) continue;
      if (position !== deleteFrom - 1) flushDeletes();
      deleteFrom = position;
      deleteCount++;
      continue;
    }

    // This item stays, or this is the start of the list: add what follows it.
    flushDeletes();
    if (afterIndex + 1 < afterEnd) {
      target.insert(positionBehind(index), afterIndex + 1, afterEnd);
    }
    afterEnd = afterIndex;
  }
}

/** Positions of a longest strictly increasing subsequence of `values`, ignoring -1. */
function longestIncreasingRun(values: readonly number[]): number[] {
  // tails[length - 1] is the position with the smallest value that ends a run of that length.
  const tails: number[] = [];
  const previous = new Array<number>(values.length).fill(-1);
  values.forEach((value, position) => {
    if (value === -1) return;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[tails[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[position] = tails[low - 1]!;
    tails[low] = position;
  });

  const run: number[] = [];
  for (
    let position = tails[tails.length - 1] ?? -1;
    position !== -1;
    position = previous[position]!
  ) {
    run.push(position);
  }
  return run.reverse();
}
