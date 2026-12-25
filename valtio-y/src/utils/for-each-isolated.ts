/**
 * Calls a function for every item, also if it throws for one of them. The first error is thrown at the
 * end, so one change that fails does not take all others down with it.
 */
export function forEachIsolated<T>(
  items: Iterable<T>,
  fn: (item: T) => void,
): void {
  const errors: unknown[] = [];
  for (const item of items) {
    try {
      fn(item);
    } catch (err) {
      errors.push(err);
    }
  }
  if (errors.length > 0) throw errors[0];
}
