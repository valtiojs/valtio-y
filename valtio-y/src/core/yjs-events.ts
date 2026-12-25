import { isYMap } from "./guards";
import type { YMapEvent } from "./yjs-types";

// Event types and type guards for Yjs observeDeep events

// Types are declared in yjs-types.ts

export function isYMapEvent(event: unknown): event is YMapEvent {
  return (
    !!event &&
    typeof event === "object" &&
    isYMap((event as { target?: unknown }).target)
  );
}
