/** Local changes to one list that are not in the document yet. */
export type PendingArrayChange = {
  /** What the local list held before the first of these changes. */
  readonly base: readonly unknown[];
  /** The same items, once it has to be looked up whether the list held one of them. */
  baseItems?: Set<unknown>;
  /** The slots an insert has opened but not filled yet, so that a failed insert can be undone. */
  gap?: ArrayGap | undefined;
};

export type ArrayGap = {
  readonly start: number;
  readonly size: number;
  /** Where the next new item goes, once the first one is written. */
  readonly next?: number;
};
