# Architecture

valtio-y creates a synchronization bridge between your Valtio state and a Yjs document. The bridge is implemented by a tree of controller proxies that operate on Yjs types and keep your Valtio proxies in sync.

## Core Philosophy: The "Live Controller" Model

- The Valtio proxy is not a snapshot. It is a live, stateful controller for a Yjs shared type.
- The proxy tree mirrors the Yjs structure and issues Yjs commands directly on mutation.
- This removes the impedance mismatch between Yjs's operational model and snapshot-based reactivity.

## Terminology

- Proxy (the what): The object you use in app code (returned by `createYjsProxy`).
- Controller proxy (the how): The Valtio proxy that directly controls a Yjs shared type by translating local edits to Y ops and reflecting remote updates. There is no separate Controller class; “controller proxy” refers to this proxy and is sometimes shortened to “controller” in this doc.
- Bridge (the why): The overall system that connects Valtio and Yjs so they stay synchronized.

## System Layers

```text
Public API (bridge)  Controller Proxy Layer (how)   Synchronization Layer        Type Conversion
(createYjsProxy)  -> (valtio-bridge.ts)         ->  (synchronizer.ts)        ->  (converter utils)
                      |                             |
                      v                             v
                 Valtio proxies  <--------------  Yjs observeDeep(yRoot)
                              ^
                              |
                     Context Write Scheduler (one transaction per microtask)
```

- Public API Layer (the bridge entrypoint): `createYjsProxy(doc, { getRoot })` creates the root controller proxy (the Valtio proxy for the chosen Y root), instantiates a coordinator to orchestrate all components, sets up sync, and returns `{ proxy, dispose, bootstrap }`.
- Controller Layer: A tree of Valtio proxies mirrors `Y.Map`/`Y.Array`. Local mutations enqueue direct-child ops into the coordinator's Write Scheduler; the scheduler flushes them in one `doc.transact(…, VALTIO_Y_ORIGIN)` per microtask.
- Synchronization Layer: A root-scoped deep observer (`yRoot.observeDeep`) handles inbound updates. It ignores the instance's own transactions and updates the controller proxies of the containers that changed.
- Type Conversion Layer: Pure utilities convert plain JS data to Yjs types and vice versa.

## Key Components and Their Roles

- `ValtioYjsCoordinator` (`valtio-y/src/core/coordinator.ts`):
  - Orchestrates all valtio-y components using dependency injection, eliminating circular dependencies.
  - Owns and wires together: `SynchronizationState` (pure data holder), `Logger` (infrastructure), `WriteScheduler` (batching/scheduling), and apply functions (business logic).
  - All dependencies flow in one direction - no cycles possible.
  - Provides a clean public API that delegates to internal components.

- `SynchronizationState` (`valtio-y/src/core/synchronization-state.ts`):
  - Pure data holder with no dependencies, encapsulates all per-instance state.
  - Manages caches (`yTypeToValtioProxy`, `valtioProxyToYType`), a reconciliation lock (`reconciling`), and whether syncing has stopped (`isDisposed`).
  - Prevents global state leakage; supports multiple independent instances.

- `WriteScheduler` (within coordinator):
  - Coalesces direct-child ops from all controller proxies, flushes once per microtask.
  - Applies deterministic map/array writes in a single transaction. Before it ends, new and moved objects are connected with the Y types that were created for them.
  - For arrays it only remembers what the list held before the first change. When it writes, it compares that with the current list and touches only the items that were added or removed.

- `getOrCreateValtioProxy` (router) (`valtio-y/src/bridge/valtio-bridge.ts`):
  - Accepts supported Yjs shared types and returns the appropriate Valtio proxy that acts as its controller. Creates the proxy if it doesn't exist in the coordinator's state cache.
  - Main internal factory for creating the bridge's controller proxies.

- Valtio Proxies (created by `valtio-bridge.ts`):
  - Materialize Valtio proxies for `Y.Map`/`Y.Array` and maintain identity via coordinator's state caches.
  - Responsibilities:
    1) Intercept local edits and enqueue only direct-child ops into the coordinator's Write Scheduler (no deep routing).
    2) Lazily materialize nested controller proxies via `getOrCreateValtioProxy` when accessing properties that are Yjs shared types.
    3) Copy assigned plain objects/arrays into controller proxies right away, so that references to them stay valid. Their Y types are created when the scheduler writes them.

- Synchronizer (`setupSyncListener`) (`valtio-y/src/synchronizer.ts`):
  - Listens via `yRoot.observeDeep`.
  - Skips the transactions that this instance made. It does not go by their origin, because other instances on the same document use the same one.
  - Updates the containers that Yjs reports as changed. For a map, it only looks at the changed keys.
  - If a container has no controller proxy yet, the next container above that has one is updated, which creates the missing ones.

- Reconciler (`reconcileValtioMap`, `reconcileValtioArray`) (`valtio-y/src/reconcile/reconciler.ts`):
  - Brings a controller proxy in line with its Y type. Nested Y types that are new get a controller proxy with their whole content.
  - Only touches the container itself, so a small change stays cheap in a large document.
  - Works with the coordinator to access state caches and logging.

## Public API Overview

- `createYjsProxy(doc, { getRoot })`:
  - Returns `{ proxy, dispose, bootstrap }`.
  - `bootstrap(data)` initializes an empty Y document from plain data using converter utilities, then locally reconciles to materialize proxies.
  - Why separate `bootstrap`: supports asynchronous data loading and explicit control over when initial content is written to the Y document (e.g., wait for remote data or user input before initializing).
  - `dispose()` stops listening to the document and stops writing local changes to it.
