---
"valtio-y": patch
---

Apply changes by other users faster in large documents. A change to a single top-level field used to compare everything in the document. Now only what has changed is touched.

This also fixes two cases in which changes were missed:

- Several proxies for the same document now stay in sync with each other, also when one of them covers only a part of it, as in `getRoot: (doc) => doc.getMap("root").get("board")`. The state also follows changes that you make to the document yourself with `VALTIO_Y_ORIGIN`.
- What a synchronous subscriber writes to the state (`subscribe(state, callback, true)`) while another user's change arrives is now synced. It used to stay local and was overwritten later.
