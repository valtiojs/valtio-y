---
"valtio-y": patch
---

Fix list changes that overwrote other users' work. Removing, inserting or moving an item used to delete and recreate every item behind it. When two users changed a list at the same time, edits got lost and items were doubled.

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
