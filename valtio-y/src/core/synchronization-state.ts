import * as Y from "yjs";
import type { YSharedContainer } from "./yjs-types";

/**
 * Type alias for any Y.js shared type that valtio-y can synchronize.
 */
export type AnySharedType = YSharedContainer;

/**
 * Pure state holder for valtio-y synchronization.
 *
 * This class contains ONLY data structures and state management logic.
 * It has ZERO dependencies on business logic modules (no circular dependencies).
 *
 * Architectural principle: Separate data from coordination.
 * - This class: Pure state (what data exists)
 * - ValtioYjsCoordinator: Orchestration (how components interact)
 * - Apply functions: Business logic (what operations to perform)
 */
export class SynchronizationState {
  // Bidirectional caches: Y type <-> Valtio proxy
  readonly yTypeToValtioProxy = new WeakMap<AnySharedType, object>();
  readonly valtioProxyToYType = new WeakMap<object, AnySharedType>();
  // The local value a list item was written from. It stands for the item until the controller
  // takes its place, right after the transaction.
  readonly yTypeToWrittenItem = new WeakMap<AnySharedType, unknown>();

  // Set by dispose(). Controllers check this instead of being unsubscribed one by one, because a
  // list of them all would keep every object alive that was ever part of the state.
  isDisposed = false;

  // Global flag used to prevent reflecting Valtio changes back into Yjs
  // during reconciliation (when Yjs -> Valtio sync is happening)
  isReconciling = false;

  // During a sync pass, arrays that have a recorded delta should not be
  // structurally reconciled to avoid double-applying (structure + delta).
  private arraysWithDeltaDuringSync: WeakSet<Y.Array<unknown>> | null = null;

  /**
   * Mark a set of arrays as having delta events during the current sync pass.
   * These arrays should skip structural reconciliation to avoid double-applying changes.
   */
  setArraysWithDeltaDuringSync(arrays: Iterable<Y.Array<unknown>>): void {
    const ws = new WeakSet<Y.Array<unknown>>();
    for (const a of arrays) ws.add(a);
    this.arraysWithDeltaDuringSync = ws;
  }

  /**
   * Clear the delta tracking for arrays (called after sync pass completes).
   */
  clearArraysWithDeltaDuringSync(): void {
    this.arraysWithDeltaDuringSync = null;
  }

  /**
   * Check if an array should skip structural reconciliation during this sync pass.
   * Returns true if the array had delta events and should not be structurally reconciled.
   */
  shouldSkipArrayStructuralReconcile(arr: Y.Array<unknown>): boolean {
    return (
      this.arraysWithDeltaDuringSync !== null &&
      this.arraysWithDeltaDuringSync.has(arr)
    );
  }
}
