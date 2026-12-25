# valtio-y

## 1.1.5

### Patch Changes

- 546a43d: Fix changes that were silently lost when they were made through a reference to a new object. valtio-y used to replace an assigned object a moment after the assignment, so a reference taken before that went dead:

  ```js
  state.items.a = { values: [] };
  const entry = state.items.a;
  const response = await fetch("/api/values");
  entry.values = await response.json(); // was lost, and is synced now
  ```

  - References also stay valid when you move an object to another list, replace a list by a filtered one, or remove an object and put it back later.
  - An invalid value inside a new object is now rejected where it is written. Before, it failed a moment later and took all other changes of that tick with it.
  - An object that you assign stays yours. Changes to the state no longer change it, so the same defaults can be assigned many times.

- 0b21fac: Fix list changes that overwrote other users' work. Removing, inserting or moving an item used to delete and recreate every item behind it. When two users changed a list at the same time, edits got lost and items were doubled.

  - Only the items that are really added or removed are written now. All others keep their content, their identity and their connection, so `state.todos[1]` is still the same object after an `unshift`.
  - Changes to long lists are faster and send far less data. Removing the first of 1000 items used to send about 100 kB and now sends about 10 bytes.
  - A change from another user that arrives in the same tick as a local list change is no longer lost.
  - An insert from another user is no longer skipped when the same value already stands at that place.
  - A list stays in order when an `observe` handler changes its `Y.Array` in response to a change.
  - Copying an object to a second place, as in `state.selected = state.todos[0]`, no longer disconnects the original.
  - `list.length = n` now shortens the list for everyone, not only locally.
  - When an insert fails because of an invalid item, no doubled items are left behind.
  - When a change cannot be written, it is taken back and all others are written. It used to take the other changes of the same tick down with it.
  - `state.list = [1, 2, 3]; delete state.list[1]` no longer loses the whole list.

- e050973: Fix a memory leak: objects that were replaced or removed stayed in memory until `dispose()` was called. A cursor position written 60 times a second, for example, leaked about 8 MB per minute.

## 1.1.4

### Patch Changes

- 147bce0: Update the tested Valtio dependency to Valtio 2.3.2, keep the peer dependency compatible with supported Valtio 2 releases, and align the tested React dependency ranges with React 19.2.6.

## 1.1.3

### Patch Changes

- ef84c31: Add compatibility for upcoming valtio version that makes `ops` in subscribe callbacks opt-in. This change calls `unstable_enableOp(true)` when available while maintaining backwards compatibility with older valtio versions.

  See: https://github.com/pmndrs/valtio/pull/1189

## 1.1.2

### Patch Changes

- a06ba03: Switch to ESM-only build, removing CommonJS support. Add proper entry points for bundlephobia compatibility and follow modern package.json export map guidelines. 👀

## 1.1.1

### Patch Changes

- bbcc527: Fix `trackedOrigins: undefined` handling in UndoManager. Previously, explicitly passing `trackedOrigins: undefined` was incorrectly replaced with the default Set. Now properly preserves `undefined` to track only changes without explicit origins, matching Yjs behavior.

## 1.1.0

### Minor Changes

- a24858c: Initial public release of valtio-y - collaborative state management for real-time applications. Two-way sync between Valtio proxies and Yjs CRDTs with zero API overhead. Write normal JavaScript, get real-time collaboration free. 👋
