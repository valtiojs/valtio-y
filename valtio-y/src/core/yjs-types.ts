import * as Y from "yjs";

// Shared Yjs container types that are deeply proxied by Valtio
export type YSharedContainer = Y.Map<unknown> | Y.Array<unknown>;
