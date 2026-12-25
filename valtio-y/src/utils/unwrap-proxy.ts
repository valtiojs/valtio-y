import { unstable_getInternalStates } from "valtio/vanilla";

const { proxyStateMap } = unstable_getInternalStates();

/**
 * Returns the object behind a Valtio proxy, only for reading: Valtio does not notice when it is
 * changed. Comparing a long list this way is ten times as fast as reading every item through the
 * proxy.
 */
export function unwrapProxy<T extends object>(value: T): Readonly<T> {
  const [target] = proxyStateMap.get(value) ?? [value];
  return target as T;
}
