---
"valtio-y": patch
---

Fix changes that were silently lost when they were made through a reference to a new object. valtio-y used to replace an assigned object a moment after the assignment, so a reference taken before that went dead:

```js
state.items.a = { values: [] };
const entry = state.items.a;
const response = await fetch("/api/values");
entry.values = await response.json(); // was lost, and is synced now
```

- References also stay valid when you move an object to another list, replace a list by a filtered one, or remove an object and put it back later.
- An invalid value inside a new object is now rejected where it is written. Before, it failed a moment later and took all other changes of that tick with it.
- An object that you assign stays yours. Changes to the state no longer change it, so the same defaults can be assigned many times.
