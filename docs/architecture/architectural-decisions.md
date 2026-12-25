# Architectural Decisions

## 1) afterTransaction vs observeDeep

- Problem: Reliably listen for remote changes, including those affecting parts of the document not yet materialized as Valtio proxies.
- Options:
  - observeDeep / observe: granular events but problematic for lazy materialization; listeners do not exist on unmaterialized nodes and require walking parents manually.
  - afterTransaction: global visibility; naïvely reconciling everything would be slow.
- Decision: Use `yRoot.observeDeep`.
- Rationale: Naturally scopes to the chosen root, avoids global reconciliation. A future switchable adapter can leverage `changedParentTypes` for very large docs.

## 2) Many Proxies (Controller Proxy Tree) vs Single Snapshot Proxy

- Problem: Shape Valtio state to enable granular reactivity and ergonomic mutations.
- Options:
  - Single proxy over `toJSON()` snapshot: simple to implement but loses identity and granular updates; requires diffing and causes update bounce.
  - Many proxies (live controller proxy tree): one Valtio proxy per `Y.Map`/`Y.Array` that issues direct Yjs ops.
- Decision: Many proxies (the Live Controller Proxy model).
- Rationale: Enables surgical UI updates with `useSnapshot` and preserves identity links between UI dependencies and specific collaborative objects.

## 3) Dependency Injection via Coordinator Pattern

- Problem: Circular dependencies between core modules (e.g., state management needing apply functions, apply functions needing state access) create tight coupling and make testing difficult.
- Options:
  - Keep circular dependencies with late binding
  - Factory function with setter injection
  - Coordinator pattern with constructor injection
- Decision: Use `ValtioYjsCoordinator` with constructor-based dependency injection.
- Architecture:
  - `ValtioYjsCoordinator`: Orchestration layer that owns and wires all components
  - `SynchronizationState`: Pure data holder with no dependencies
  - `Logger`: Infrastructure for logging
  - `WriteScheduler`: Batching and scheduling logic
  - Apply functions: Business logic for applying operations
- Rationale:
  - **Eliminates circular dependencies**: All dependencies flow in ONE direction - no cycles possible
  - **Separation of concerns**: Clear boundaries between orchestration, state, logging, and business logic
  - **Testability**: Each component can be tested in isolation with proper mocks
  - **Maintainability**: Explicit dependency graph makes the system easier to understand and modify
- Trade-offs: Requires slightly more boilerplate for wiring, but the benefits of clean architecture outweigh the cost.

## 4) Encapsulated State vs Global Module State

- Problem: Where to store instance-scoped caches and flags.
- Options: Module-level globals vs per-instance state management.
- Decision: Encapsulate in `SynchronizationState` (owned by `ValtioYjsCoordinator`).
- Rationale: Prevents cross-instance interference, simplifies tests, and makes lifecycle management explicit (`dispose`).
- Consequence: Controller proxies are only reachable through WeakMaps. A list of their subscriptions would keep every object in memory that was ever part of the state, so `dispose` sets a flag that each controller checks instead of unsubscribing them one by one.

## 5) Assigned Objects: Controller Proxies Right Away vs After the Write

- Problem: An assigned plain object has no Y type until the scheduler writes it at the end of the microtask. If the Valtio tree held the plain value until then, nested edits would surface as deeper paths on the parent. And a reference taken in that window, as in `state.items[key] = {}; const entry = state.items[key]`, would go dead when the value is replaced by its controller proxy: every later change made through it is silently lost.
- Options:
  - Parent-level nested routing: detect `path.length > 1` in parent subscriptions and manually forward to child Y types. Parents then change grandchildren, which violates encapsulation and does not scale with depth.
  - Replace the plain values after the write. Simple, but references taken before that go dead.
  - Write at once instead of batching. References stay valid, but every change becomes a transaction and a network message of its own.
  - Copy the assigned object into controller proxies right away, and connect these with their Y types when they are written.
- Decision: Controller proxies right away (`copyIntoState`), connected during the write (`bindControllers`).
- Rationale: References stay valid and writes stay batched. Parents only handle direct children, at any depth.
- Consequences:
  - A controller proxy can change its Y type. Yjs cannot move a type, so moving an object deletes it in one place and creates it again in another. The controller proxy is then connected with the new Y type, so references survive moves as well. If the object's own Y type is still in the document, it was copied, and the copy gets a controller proxy of its own.
  - The assigned object is left alone. It belongs to the app, which can assign the same defaults many times or pass a frozen snapshot. What the app still changes in it during the same tick, as in `state.todos.push(todo); todo.tags.push("new")`, is repeated on the state before the write (`repeatLateEdits`).
  - `const entry = (state.items[key] = {})` gives the app its own object, not the one in the state. That is how assignments work in JavaScript.

## 6) Per-Controller vs Centralized Batching

- Problem: Interleaved `doc.transact` calls across controller proxies lead to re-entrancy, partial shapes, and hard-to-reason timing during object insertion.
- Options:
  - Per-controller-proxy batching: simpler but still allows competing transactions in the same tick.
  - Centralized batching: one scheduler per coordinator flushes once per microtask.
- Decision: Centralized batching via `WriteScheduler` (owned by `ValtioYjsCoordinator`).
- Rationale: Guarantees a single transaction per tick, deterministic ordering (arrays → map deletes → map sets), coalesces duplicate writes, and connects new objects with their controller proxies before anyone else sees the transaction.

## 7) Why a Reconciliation Lock when Yjs already does CRDTs?

- Problem: Yjs reconciles concurrent edits in the Y document, but our bridge must mirror Y → Valtio and translate Valtio → Y. Without a guard, inbound structural writes to the Valtio proxy would be observed by controller proxies and reflected back into Y, causing loops and redundant transactions.
- Options:
  - Rely solely on Yjs origin checks: prevents the synchronizer from acting on our own Y transactions, but does not stop controller-proxy listeners from creating new Y transactions in response to reconciler writes.
  - Add a reconciliation lock at the Valtio layer: mark a critical section so controller-proxy subscriptions no-op while the reconciler mutates the proxy.
- Decision: Use a reconciliation lock (`withReconcilingLock`) for the one controller proxy that is being changed.
- Rationale: Separates responsibilities and keeps flows one-way during inbound updates. Skipping the instance's own transactions stops Yjs-level echo; the lock stops Valtio-level reflection. Together they avoid feedback loops, reduce redundant writes/relay traffic, and ensure deterministic, cheap reconciliation.
- Consequence: The lock is not global. A synchronous subscriber of the app can write to the state while an inbound change is applied, for example to keep a count up to date, and that is synced like any other write. The exception is a list: while it is being changed, its own synchronous subscribers must not change it too.

## 8) Array Changes: Compare Lists Instead of Replaying Index Writes

- Problem: Valtio reports array changes as writes to indexes. `arr.shift()` on a list of 1000 items arrives as 999 writes and one delete. Replaying those on the `Y.Array` deletes and recreates every item behind the change. That discards what other users do to those items, doubles items when two users change the list at the same time, breaks references to them, and sends the whole list over the network.
- Options:
  - Replay index operations and merge them into sets, deletes and replaces: simple cases work, but a shift cannot be told apart from real replacements.
  - Recognize array methods from their patterns of writes: brittle, and it fails when several methods run in one tick.
  - Compare what the list held before the tick with what it holds when the tick is written.
- Decision: Compare lists. The controller notes that the list has changed and what it held before the first change. When the change is written, items are matched by identity (`scheduling/match-items.ts`), and only unmatched items are deleted or inserted (`scheduling/array-apply.ts`).
- Changes from other users can reach the `Y.Array` before the local change is written. The current content of the `Y.Array` is therefore matched with the same starting point, so that both changes are kept. While a list has unwritten changes, the reconciler leaves it alone. It is brought up to date right after they are written.
- The starting point comes from the local list, not from the `Y.Array`. The library must never delete an item that the local list did not hold, for example one that has just arrived when an `observe` handler changes the list.
- Consequences:
  - Items that stay keep their Y type, their controller proxy and their pending edits.
  - A moved item is deleted and inserted again, because Yjs has no move operation. When two users move the same item at the same time, it ends up in both places. Applications with high-frequency concurrent reordering should consider fractional indexing.
  - Equal primitive values cannot be told apart. They are matched in order.

## 9) Y→Valtio: Which Part of the State to Update

- Problem: An inbound change must reach the right controller proxies exactly once, and a small change must stay cheap in a large document.
- Options:
  - Compare the nearest container that has a controller proxy with everything below it. This also repairs differences that have other causes. But one changed key at the top walks through the whole document.
  - Repeat exactly what Yjs reports: the changed keys of a map, or the delta of a list. The positions in a delta are only right if the list has not changed since. An `observe` handler of the app can change it once more before the synchronizer is called, and then items end up in the wrong place or twice.
  - Use the events to find out what has changed, and take the values from the document.
- Decision: Look only at what Yjs reports as changed, and bring it in line with the document as it is now. For a map, these are the changed keys. A list is compared with the `Y.Array` as a whole, and what lies between the first and the last difference is replaced.
- Rationale: Yjs reports every container that changed. One that is new in a transaction is not reported itself, because it arrives with its parent, and then it gets a controller proxy with its whole content. Taking the values from the document means that nothing can be applied twice.
- Consequences:
  - The cost of a change does not depend on the size of the rest of the document.
  - Nothing repairs a missed change later on. So only the instance's own transactions are skipped, not every transaction with the library's origin: other instances on the same document use the same origin, and so do apps that want their own changes to be undoable.
  - A container can still have no controller proxy when it changes, for example a copy that an `update` handler edits right after it was written. Then the next container above that has one is updated, which creates the missing ones.

## 10) Validation and Rollback on Assignment Errors

- Problem: When a user assigns invalid data (e.g., objects with `undefined`, functions, or non-plain objects) to a Valtio proxy, the assignment happens immediately in Valtio's state, but validation may fail later during the asynchronous Yjs flush. This creates an inconsistent state where the Valtio proxy contains invalid data that was never written to Yjs.
- Options:
  - **Shallow validation only**: Fast but allows nested invalid data to create inconsistency.
  - **Deep validation with no rollback**: Catches errors but leaves Valtio in inconsistent state.
  - **Deep validation with rollback**: Catches all errors and restores Valtio to previous valid state.
- Decision: Use deep validation with rollback for both maps and arrays.
- Implementation:
  - Validate synchronously using `validateDeepForSharedState` before enqueueing operations
  - Wrap validation and enqueue logic in try/catch blocks
  - On error, rollback the proxy to previous state using strategy appropriate to the data structure:
    - **Arrays**: Take back the rejected write. JavaScript inserts by first moving the later items to the right, so the places that were opened for the insert are closed again (`trackArrayGap` and `undoArraySet` in `bridge/controller-helpers.ts`). Other changes of the same tick stay.
    - **Maps**: Use Valtio operation metadata to restore previous key values
  - Re-throw error to allow user-level error handling
- Rationale:
  - **Consistency**: Valtio proxy and Yjs document always stay in sync
  - **Error clarity**: Errors are thrown synchronously where the assignment happens
  - **Predictability**: Both map and array subscriptions behave identically
  - **Recoverability**: User code can catch and handle validation errors
- Benefits:
  - Prevents partial state corruption on validation failures
  - Eliminates unhandled promise rejections from async validation
  - Provides clear error messages at the point of invalid assignment
  - Enables defensive programming patterns with try/catch
- Test Coverage: See `valtio-y/tests/integration/error-handling.spec.ts` ("Map Validation and Rollback" suite) for comprehensive validation scenarios

## 11) No Implicit Type Conversions (Date, RegExp, etc.)

- Problem: JavaScript has several built-in types (Date, RegExp, URL, etc.) that could potentially be "magically" converted to strings or other primitive representations for storage in Yjs, but this creates ambiguity about what's actually stored and how it will be deserialized.
- Options:
  - **Implicit conversion**: Automatically convert Date → ISO string, RegExp → string representation, etc.
  - **Explicit conversion only**: Reject these types and require users to convert them explicitly.
- Decision: Reject non-plain objects including Date, RegExp, URL, and require explicit conversion.
- Rationale:
  - **Explicitness over magic**: Users should explicitly convert `date.toISOString()` or `regex.toString()` to make serialization obvious
  - **Predictability**: Clear contract about what types are allowed eliminates surprises
  - **No ambiguity**: Prevents confusion about whether a string is a date/regex or just a string
  - **Deserialization control**: Users handle both serialization and deserialization, maintaining full control
  - **Consistency**: All non-plain objects are rejected uniformly - no special cases
- Implementation:
  - `validateDeepForSharedState` rejects all non-plain objects except:
    - Primitives (string, number, boolean, null)
    - Plain objects (created with `{}` or `Object.create(null)`)
    - Plain arrays
    - Y.js collaborative types (Y.Map, Y.Array)
- Examples:

  ```typescript
  // ❌ Rejected - implicit conversion
  proxy.date = new Date();

  // ✅ Accepted - explicit conversion
  proxy.date = new Date().toISOString();

  // ❌ Rejected - implicit conversion
  proxy.pattern = /test/i;

  // ✅ Accepted - explicit conversion
  proxy.pattern = /test/i.toString(); // or .source
  ```

- Benefits:
  - Clear mental model: only primitives, plain objects/arrays, and Y.js types are allowed
  - No hidden conversions that could surprise users
  - Forces good practices: explicit serialization/deserialization
  - Easier to debug: what you assign is what gets stored (no transformations)
  - Better TypeScript support: no special cases to type
- Test Coverage: See `tests/integration/error-handling.spec.ts` for validation of type rejection
