---
"@lowalch/tanstack-db": patch
---

With `settle: "commit"`, a create under a provisional key (one its input does not carry in its key field, so the server names the row) settles at the feed instead of keeping its pending row as a saved one: the feed's row, under the server's key, replaces it without a duplicate.
