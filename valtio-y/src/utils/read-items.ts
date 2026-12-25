import { unstable_getInternalStates } from "valtio/vanilla";

const { proxyStateMap } = unstable_getInternalStates();

/**
 * Returns the items of a local list without Valtio's proxy around it. They are only meant for reading.
 * Comparing a list means reading all of it, and through the proxy every item takes ten times as long.
 */
export function readItems(list: readonly unknown[]): readonly unknown[] {
  const [items] = proxyStateMap.get(list) ?? [list];
  return items as readonly unknown[];
}
