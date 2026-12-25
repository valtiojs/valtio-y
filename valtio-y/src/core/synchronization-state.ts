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
}
