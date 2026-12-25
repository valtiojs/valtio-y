---
"valtio-y": patch
---

Fix a memory leak: objects that were replaced or removed stayed in memory until `dispose()` was called. A cursor position written 60 times a second, for example, leaked about 8 MB per minute.
