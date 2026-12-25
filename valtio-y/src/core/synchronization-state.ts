import type { YSharedContainer } from "./yjs-types";

/**
 * Type alias for any Y.js shared type that valtio-y can synchronize.
 */
export type AnySharedType = YSharedContainer;

/** An object that was assigned to the state, and what it held at that time. */
export type AssignedObject = {
  readonly original: object;
  readonly content: unknown[] | Record<string, unknown>;
};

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
  // The local value a Y type was written from, until the Y type has a controller.
  readonly yTypeToWrittenValue = new WeakMap<AnySharedType, unknown>();
  // The controllers of objects that were assigned since the last write.
  readonly assignedObjects = new Map<object, AssignedObject>();
  // How to end the subscription of each controller. After that it is not in here any more.
  readonly unsubscribers = new WeakMap<object, () => void>();
  // Controllers to check after the next write (see releaseRemoved).
  readonly releaseCandidates = new Set<object>();

  // Set by dispose(). Controllers check this instead of being unsubscribed one by one, because a
  // list of them all would keep every object alive that was ever part of the state.
  isDisposed = false;

  // Global flag used to prevent reflecting Valtio changes back into Yjs
  // during reconciliation (when Yjs -> Valtio sync is happening)
  isReconciling = false;

  /** Makes a controller stand for this Y type, instead of the one it stood for before. */
  bind(yType: AnySharedType, controller: object): void {
    const previous = this.valtioProxyToYType.get(controller);
    if (previous) this.yTypeToValtioProxy.delete(previous);
    this.yTypeToValtioProxy.set(yType, controller);
    this.valtioProxyToYType.set(controller, yType);
    this.yTypeToWrittenValue.delete(yType);
  }
}
