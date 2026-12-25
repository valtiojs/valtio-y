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

  // Track unsubscribe function for Valtio subscriptions per Y type
  readonly yTypeToUnsubscribe = new WeakMap<AnySharedType, () => void>();

  // Track all unsubscribe functions for a full dispose
  private readonly allUnsubscribers = new Set<() => void>();

  // Global flag used to prevent reflecting Valtio changes back into Yjs
  // during reconciliation (when Yjs -> Valtio sync is happening)
  isReconciling = false;

  /**
   * Register a subscription cleanup function for a Y type.
   * If a subscription already exists for this type, it will be cleaned up first.
   */
  registerSubscription(yType: AnySharedType, unsubscribe: () => void): void {
    const existing = this.yTypeToUnsubscribe.get(yType);
    if (existing) existing();
    this.yTypeToUnsubscribe.set(yType, unsubscribe);
    this.allUnsubscribers.add(unsubscribe);
  }

  /**
   * Unregister and cleanup a subscription for a Y type.
   * Safe to call even if no subscription exists.
   */
  unregisterSubscription(yType: AnySharedType): void {
    const unsubscribe = this.yTypeToUnsubscribe.get(yType);
    if (!unsubscribe) return;
    this.yTypeToUnsubscribe.delete(yType);
    this.allUnsubscribers.delete(unsubscribe);
    try {
      unsubscribe();
    } catch {
      // ignore errors during best-effort cleanup
    }
  }

  /**
   * Register a generic disposable callback (e.g., for leaf node observers).
   * Used for cleanup tasks that don't map directly to Y types.
   */
  registerDisposable(dispose: () => void): void {
    this.allUnsubscribers.add(dispose);
  }

  /**
   * Dispose all registered subscriptions and cleanup callbacks.
   * Errors during cleanup are silently ignored to ensure all cleanups attempt to run.
   */
  disposeAll(): void {
    for (const unsub of this.allUnsubscribers) {
      try {
        unsub();
      } catch {
        // ignore - best effort cleanup
      }
    }
    this.allUnsubscribers.clear();
  }
}
