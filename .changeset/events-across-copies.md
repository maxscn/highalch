---
"@lowalch/tanstack-db": patch
"@highalch/alchemy-domain": patch
---

A command replying with `LowAlch.Events(...)` is now recognised when its domain package and the app's client resolve different copies of `@lowalch/tanstack-db` (package-manager peer variants). Before, such a call silently fell back to settling at the feed, or, with `settle: "commit"`, to keeping its optimistic rows. `Alchemy.noFlickerBack` judges each command only until the next command on the same row starts.
