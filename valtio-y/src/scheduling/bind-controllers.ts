import type { ValtioYjsCoordinator } from "../core/coordinator";
import type { AnySharedType } from "../core/synchronization-state";
import { isYArray, isYMap, isYSharedContainer } from "../core/guards";
import { isInDocument } from "../core/types";
import type { PostTransactionQueue } from "./post-transaction-queue";

/**
 * Connects the Y types that were just written with the objects they were written from, so that
 * references to these objects stay valid. That goes for new objects, and for objects that were
 * moved: Yjs cannot move a type, so theirs was deleted in one place and created again in another.
 *
 * An object whose own Y type is still in the document was copied. The copy gets a controller of its
 * own, but only after the transaction, because putting it into the state calls subscribers.
 */
export function bindControllers(
  coordinator: ValtioYjsCoordinator,
  newTypes: readonly AnySharedType[],
  postQueue: PostTransactionQueue,
  withReconcilingLock: (fn: () => void) => void,
): void {
  const { state } = coordinator;
  // What these hold in the state is not the same as in the document yet.
  const unfinished = new Set<AnySharedType>();

  const bind = (yType: AnySharedType): void => {
    const controller = state.yTypeToWrittenValue.get(yType) as object;
    const previous = state.valtioProxyToYType.get(controller);
    if (!previous || isInDocument(previous)) {
      unfinished.add(yType.parent as AnySharedType);
      return;
    }
    state.bind(yType, controller);
    // Where it was before can be gone, and still hold it.
    let parent = previous.parent;
    while (parent && !isInDocument(parent)) {
      const former = state.yTypeToValtioProxy.get(parent as AnySharedType);
      if (former) state.releaseCandidates.add(former);
      parent = (parent as AnySharedType).parent;
    }
    // A new list can have holes, which are not written.
    if (isYArray(yType) && (controller as []).length !== yType.length) {
      unfinished.add(yType);
    }
    yType.forEach((child: unknown) => {
      if (isYSharedContainer(child)) bind(child);
    });
  };
  for (const yType of newTypes) {
    // It can be gone already, together with a list that was replaced later in this transaction.
    if (isInDocument(yType)) bind(yType);
  }

  for (const container of unfinished) {
    if (isYMap(container)) {
      coordinator.requestMapStructuralFinalize(
        container,
        postQueue,
        withReconcilingLock,
      );
    } else {
      coordinator.requestArrayStructuralFinalize(
        container,
        postQueue,
        withReconcilingLock,
      );
    }
  }
}
