import * as Y from "yjs";
import { SynchronizationState } from "./synchronization-state";
import { createLogger, type Logger, type LogLevel } from "./logger";
import {
  WriteScheduler,
  type ApplyFunctions,
} from "../scheduling/write-scheduler";
import { applyMapDeletes, applyMapSets } from "../scheduling/map-apply";
import { applyArrayChanges } from "../scheduling/array-apply";
import { bindControllers } from "../scheduling/bind-controllers";
import { repeatLateEdits } from "../scheduling/late-edits";
import { reconcileContainer } from "../reconcile/reconciler";
import type { AnySharedType } from "./synchronization-state";
import type { PendingArrayChange } from "../scheduling/batch-types";
import type { PostTransactionQueue } from "../scheduling/post-transaction-queue";

/**
 * Orchestrates all valtio-y components using dependency injection.
 *
 * This coordinator eliminates circular dependencies by:
 * 1. Owning all components (state, logger, scheduler)
 * 2. Wiring dependencies at construction via constructor injection
 * 3. Providing a clean public API that delegates to internal components
 *
 * Architecture:
 * - ValtioYjsCoordinator: Orchestration layer (this class)
 * - SynchronizationState: Pure data holder (no dependencies)
 * - Logger: Infrastructure for logging
 * - WriteScheduler: Batching and scheduling logic
 * - Apply functions: Business logic for applying operations
 *
 * All dependencies flow in ONE direction - no cycles possible.
 */
export class ValtioYjsCoordinator {
  // Exposed for components that need state/logging
  readonly state: SynchronizationState;
  readonly logger: Logger;

  // Internal components
  private readonly scheduler: WriteScheduler;

  constructor(doc: Y.Doc, logLevel?: LogLevel) {
    // Create pure components with no dependencies
    this.state = new SynchronizationState();
    this.logger = createLogger(logLevel ?? "off");

    // Wire up apply functions with proper dependencies via closures
    // This eliminates the need for setter injection
    const applyFunctions: ApplyFunctions = {
      repeatLateEdits: () => {
        repeatLateEdits(this);
      },

      applyArrayChanges: (changes, newTypes, queue) => {
        applyArrayChanges(this, changes, newTypes, queue);
      },

      applyMapDeletes: (deletes) => {
        applyMapDeletes(deletes, this.logger);
      },

      applyMapSets: (sets, newTypes) => {
        applyMapSets(sets, newTypes, this);
      },

      bindControllers: (newTypes, queue) => {
        bindControllers(this, newTypes, queue);
      },
    };

    // Create scheduler with all dependencies (constructor injection)
    // No setter injection needed - fully initialized immediately
    this.scheduler = new WriteScheduler(doc, this.logger, applyFunctions);
  }

  // ===== Coordination Methods =====

  /**
   * Changes a controller to match the document, without writing that back. Only this controller is
   * locked. A subscriber of the app that is called in the meantime can write to the others, and those
   * changes have to be synced.
   */
  withReconcilingLock(controller: object, fn: () => void): void {
    const previous = this.state.reconciling;
    this.state.reconciling = controller;
    try {
      fn();
    } finally {
      this.state.reconciling = previous;
    }
  }

  // ===== Public API - Delegates to Scheduler =====

  enqueueMapSet(yMap: Y.Map<unknown>, key: string, value: unknown): void {
    this.scheduler.enqueueMapSet(yMap, key, value);
  }

  enqueueMapDelete(yMap: Y.Map<unknown>, key: string): void {
    this.scheduler.enqueueMapDelete(yMap, key);
  }

  hasPendingMapChange(yMap: Y.Map<unknown>, key: string): boolean {
    return this.scheduler.hasPendingMapChange(yMap, key);
  }

  enqueueArrayChange(
    yArray: Y.Array<unknown>,
    getItemsBefore: () => readonly unknown[],
  ): PendingArrayChange {
    return this.scheduler.enqueueArrayChange(yArray, getItemsBefore);
  }

  getPendingArrayChange(
    yArray: Y.Array<unknown>,
  ): PendingArrayChange | undefined {
    return this.scheduler.getPendingArrayChange(yArray);
  }

  isOwnTransaction(transaction: Y.Transaction): boolean {
    return this.scheduler.isOwnTransaction(transaction);
  }

  /** Stops writing local changes to the document. */
  dispose(): void {
    this.state.isDisposed = true;
  }

  /** Brings the controller of a container in line with it, once the transaction is over. */
  requestStructuralFinalize(
    container: AnySharedType,
    queue: PostTransactionQueue,
  ): void {
    queue.enqueue(() => reconcileContainer(this, container));
  }
}
