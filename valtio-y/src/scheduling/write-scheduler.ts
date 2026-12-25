import * as Y from "yjs";
import type { PendingArrayChange } from "./batch-types";
import type { Logger } from "../core/logger";
import type { AnySharedType } from "../core/synchronization-state";
import { VALTIO_Y_ORIGIN } from "../core/constants";
import { PostTransactionQueue } from "./post-transaction-queue";
import { ValtioYTransactionError } from "../core/errors";

/**
 * Apply functions that WriteScheduler delegates to.
 * Injected at construction via dependency injection - no setter injection needed.
 */
export interface ApplyFunctions {
  repeatLateEdits: () => void;
  // The apply functions add the shared types they create to `newTypes`.
  applyArrayChanges: (
    arrayChanges: Map<Y.Array<unknown>, PendingArrayChange>,
    newTypes: AnySharedType[],
    postQueue: PostTransactionQueue,
    withReconcilingLock: (fn: () => void) => void,
  ) => void;
  applyMapDeletes: (mapDeletes: Map<Y.Map<unknown>, Set<string>>) => void;
  applyMapSets: (
    mapSets: Map<Y.Map<unknown>, Map<string, unknown>>,
    newTypes: AnySharedType[],
  ) => void;
  bindControllers: (
    newTypes: AnySharedType[],
    postQueue: PostTransactionQueue,
    withReconcilingLock: (fn: () => void) => void,
  ) => void;
  withReconcilingLock: (fn: () => void) => void;
}

export class WriteScheduler {
  private readonly doc: Y.Doc;
  private readonly log: Logger;
  private readonly applyFunctions: ApplyFunctions;

  // Write scheduler state
  private flushScheduled = false;

  // Pending ops, deduped per target and key
  private pendingMapSets = new Map<Y.Map<unknown>, Map<string, unknown>>();
  private pendingMapDeletes = new Map<Y.Map<unknown>, Set<string>>();
  private pendingArrayChanges = new Map<Y.Array<unknown>, PendingArrayChange>();

  /**
   * Constructor injection - all dependencies provided upfront.
   * No incomplete initialization possible - WriteScheduler is ready to use immediately.
   *
   * @param doc - Y.Doc instance for transactions
   * @param log - Logger instance for debug and trace output
   * @param applyFunctions - Callbacks for applying batched operations
   */
  constructor(doc: Y.Doc, log: Logger, applyFunctions: ApplyFunctions) {
    this.doc = doc;
    this.log = log;
    this.applyFunctions = applyFunctions;
  }

  // Enqueue operations
  enqueueMapSet(yMap: Y.Map<unknown>, key: string, value: unknown): void {
    let perMap = this.pendingMapSets.get(yMap);
    if (!perMap) {
      perMap = new Map();
      this.pendingMapSets.set(yMap, perMap);
    }
    perMap.set(key, value);
    // ensure delete is overridden by set
    const delSet = this.pendingMapDeletes.get(yMap);
    if (delSet) delSet.delete(key);
    this.scheduleFlush();
  }

  enqueueMapDelete(yMap: Y.Map<unknown>, key: string): void {
    let perMap = this.pendingMapDeletes.get(yMap);
    if (!perMap) {
      perMap = new Set();
      this.pendingMapDeletes.set(yMap, perMap);
    }
    perMap.add(key);
    // delete overrides any pending set
    const setMap = this.pendingMapSets.get(yMap);
    if (setMap) setMap.delete(key);
    this.scheduleFlush();
  }

  /** Whether a local change to this key is not in the document yet. */
  hasPendingMapChange(yMap: Y.Map<unknown>, key: string): boolean {
    const isSet = this.pendingMapSets.get(yMap)?.has(key);
    return isSet || this.pendingMapDeletes.get(yMap)?.has(key) || false;
  }

  /**
   * Notes that the local list for this Y.Array has changed. What changed is worked out when the
   * change is written, by comparing the list with what it held before.
   */
  enqueueArrayChange(
    yArray: Y.Array<unknown>,
    getItemsBefore: () => readonly unknown[],
  ): PendingArrayChange {
    let change = this.pendingArrayChanges.get(yArray);
    if (!change) {
      change = { base: getItemsBefore() };
      this.pendingArrayChanges.set(yArray, change);
    }
    this.scheduleFlush();
    return change;
  }

  getPendingArrayChange(
    yArray: Y.Array<unknown>,
  ): PendingArrayChange | undefined {
    return this.pendingArrayChanges.get(yArray);
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    this.log.debug("[scheduler] scheduleFlush");
    queueMicrotask(() => this.flush());
  }

  private flush(): void {
    this.log.debug("[scheduler] flush start");
    try {
      this.applyFunctions.repeatLateEdits();
    } finally {
      // An invalid late edit is reported, but does not stop the other changes.
      this.writePending();
    }
  }

  private writePending(): void {
    this.flushScheduled = false;
    const doc = this.doc;
    // Snapshot pending and clear before running to avoid re-entrancy issues
    const arrayChanges = this.pendingArrayChanges;
    const mapSets = this.pendingMapSets;
    const mapDeletes = this.pendingMapDeletes;
    this.pendingArrayChanges = new Map();
    this.pendingMapSets = new Map();
    this.pendingMapDeletes = new Map();

    if (
      arrayChanges.size === 0 &&
      mapSets.size === 0 &&
      mapDeletes.size === 0
    ) {
      return;
    }

    this.log.trace("[scheduler] flushing transaction", {
      arrayChanges: arrayChanges.size,
      mapSets: mapSets.size,
      mapDeletes: mapDeletes.size,
    });

    // Create post-transaction queue for callbacks
    const postQueue = new PostTransactionQueue(this.log);
    const newTypes: AnySharedType[] = [];

    doc.transact(() => {
      // Apply operations with error context for debugging.
      // Lists come first: an object that leaves its list here needs none of its own changes.
      try {
        this.applyFunctions.applyArrayChanges(
          arrayChanges,
          newTypes,
          postQueue,
          this.applyFunctions.withReconcilingLock,
        );
      } catch (err) {
        this.log.error("[scheduler] Error applying array operations", {
          error: err,
          arrayCount: arrayChanges.size,
        });
        throw new ValtioYTransactionError(
          "Failed to apply array operations",
          "array-operations",
          err,
        );
      }

      try {
        this.applyFunctions.applyMapDeletes(mapDeletes);
      } catch (err) {
        this.log.error("[scheduler] Error applying map deletes", {
          error: err,
          mapCount: mapDeletes.size,
        });
        throw new ValtioYTransactionError(
          "Failed to apply map delete operations",
          "map-deletes",
          err,
        );
      }

      try {
        this.applyFunctions.applyMapSets(mapSets, newTypes);
      } catch (err) {
        this.log.error("[scheduler] Error applying map sets", {
          error: err,
          mapCount: mapSets.size,
        });
        throw new ValtioYTransactionError(
          "Failed to apply map set operations",
          "map-sets",
          err,
        );
      }

      // Before the transaction ends, because then subscribers of the document can already write to
      // the new objects.
      this.applyFunctions.bindControllers(
        newTypes,
        postQueue,
        this.applyFunctions.withReconcilingLock,
      );
    }, VALTIO_Y_ORIGIN);

    // Flush post-transaction callbacks with reconciling lock
    postQueue.flush(this.applyFunctions.withReconcilingLock);
  }
}
