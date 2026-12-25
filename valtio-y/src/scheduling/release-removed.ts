import type { ValtioYjsCoordinator } from "../core/coordinator";
import { isInDocument } from "../core/types";

/**
 * Ends the subscriptions of objects that are not in the document, while something in them is.
 *
 * An object listens to its children. After `state.user = { ...state.user, name }`, these belong to the
 * new object, but they would still notify the old one of every change, and keep it in memory.
 */
export function releaseRemoved(coordinator: ValtioYjsCoordinator): void {
  // A local change that is not written yet can still bring an object back.
  if (coordinator.hasPendingChanges()) return;

  const { unsubscribers, valtioProxyToYType, releaseCandidates } =
    coordinator.state;
  const isIn = (value: object) => isInDocument(valtioProxyToYType.get(value));
  const holdsPartOfDocument = (value: object): boolean =>
    Object.values(value).some(
      (child) =>
        valtioProxyToYType.has(child) &&
        (isIn(child) || holdsPartOfDocument(child)),
    );

  for (const controller of releaseCandidates) {
    const unsubscribe = unsubscribers.get(controller);
    if (!unsubscribe || isIn(controller)) continue;
    if (!holdsPartOfDocument(controller)) continue;
    unsubscribe();
    unsubscribers.delete(controller);
  }
  releaseCandidates.clear();
}
