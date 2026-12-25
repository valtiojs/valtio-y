import type * as Y from "yjs";
import type { ValtioYjsCoordinator } from "../core/coordinator";
import { forEachIsolated } from "../utils/for-each-isolated";
import { repeatChanges } from "./match-items";

/**
 * An assigned object is copied into the state. Code that goes on filling the original in the same
 * tick, as in `state.todos.push(todo); todo.tags.push("new")`, still expects that to count. So what
 * has changed in the originals since then is repeated on the copies before they are written.
 */
export function repeatLateEdits(coordinator: ValtioYjsCoordinator): void {
  const { assignedObjects, releaseCandidates } = coordinator.state;
  try {
    // Objects that are assigned here are added to the map, and visited as well.
    forEachIsolated(assignedObjects, ([controller, { original, content }]) => {
      if (Array.isArray(content)) {
        repeatOnList(
          coordinator,
          controller as unknown[],
          content,
          original as unknown[],
        );
      } else {
        repeatOnMap(
          coordinator,
          controller as Record<string, unknown>,
          content,
          original as Record<string, unknown>,
        );
      }
    });
  } finally {
    // An object that was replaced again in the same tick is never written.
    for (const controller of assignedObjects.keys()) {
      releaseCandidates.add(controller);
    }
    assignedObjects.clear();
  }
}

function repeatOnMap(
  coordinator: ValtioYjsCoordinator,
  controller: Record<string, unknown>,
  before: Record<string, unknown>,
  now: Record<string, unknown>,
): void {
  const yMap = coordinator.state.valtioProxyToYType.get(controller);
  for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
    if (before[key] === now[key]) continue;
    // What was changed through the state in the meantime stays.
    if (coordinator.hasPendingMapChange(yMap as Y.Map<unknown>, key)) continue;
    if (Object.hasOwn(now, key)) controller[key] = now[key];
    else delete controller[key];
  }
}

function repeatOnList(
  coordinator: ValtioYjsCoordinator,
  controller: unknown[],
  before: unknown[],
  original: unknown[],
): void {
  const isSame = before.every((item, index) => item === original[index]);
  if (isSame && before.length === original.length) return;

  // The state holds copies of the items, so all three are compared by their originals.
  const { assignedObjects } = coordinator.state;
  const toOriginal = (item: unknown): unknown =>
    assignedObjects.get(item as object)?.original ?? item;
  // This filter only skips holes, so `delete list[i]` removes the item.
  const now = original.filter(() => true);
  repeatChanges(
    before.map(toOriginal),
    now.map(toOriginal),
    controller.map(toOriginal),
    {
      delete: (position, count) => controller.splice(position, count),
      insert: (position, start, end) =>
        controller.splice(position, 0, ...now.slice(start, end)),
    },
  );
}
