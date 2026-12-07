---
"@lowalch/tanstack-db": patch
---

Add `confirm` to `inserts` and `updates`: a command whose reply carries the row settles `Committed` at the reply (`null` settles through the feed). The replied row is written to the loaded subsets and held against older feed entries until the feed delivers the command or `settleTimeout` passes.
