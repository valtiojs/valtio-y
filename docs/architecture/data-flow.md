# Data Flow

## 1) Local Change (UI -> Yjs -> Network)

Scenario: `userProxy.profile.email = '...'` in the UI.

1. Accessing `profile` returns the `profile` controller proxy (a Valtio proxy for a `Y.Map`). This proxy is the object you use; it performs the controller behavior under the hood.
2. The Valtio subscription on the object proxy receives a top-level `set` operation for `email`.
3. The operation is enqueued into the coordinator's write scheduler.
4. On the next microtask, the scheduler flushes all pending operations in a single `doc.transact(..., VALTIO_Y_ORIGIN)`.
5. Inside the transaction, `yProfileMap.set('email', '...')` is called (or convert complex values using converter utilities if needed).
6. The transaction ends.
7. `yRoot.observeDeep` callback fires, but the handler ignores it because the transaction is its own.
8. `doc.on('update')` may fire via the provider and propagate to peers.

Note: A plain object/array that is assigned to a controller proxy is replaced right away by a copy that consists of controller proxies. The copy has no Y type in the document yet, so its nested edits need no operations of their own: it is written with what it holds when the scheduler flushes. Before that transaction ends, its controller proxies are connected with the new Y types. References to it stay valid throughout, and nested edits are always handled by the child's own controller proxy.

## 2) Remote Change (Network -> Yjs -> UI)

Scenario: A peer inserts a new item into a shared list (a `Y.Array`).

1. The provider applies the update: `Y.applyUpdate(doc, update)`.
2. `yRoot.observeDeep` callback fires with events and a transaction object.
3. The synchronizer checks that the transaction is not one of its own and processes the events.
4. For each event, it looks up the controller proxy of the container that changed.
5. The reconciler brings that proxy in line with the document. In a `Y.Map` it only looks at the changed keys. A `Y.Array` is compared, and what lies between the first and the last difference is replaced. New nested Y types get controller proxies with their whole content.
6. This happens under a reconciliation lock for that one proxy (to prevent reflection back to Yjs).
7. Valtio detects the changes; components using `useSnapshot` of that proxy re-render.
