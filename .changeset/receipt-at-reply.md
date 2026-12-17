---
"@lowalch/tanstack-db": patch
---

Add `command.receipt(input)` and `LowAlch.receipt(transaction)`: a promise of `Receipt | E` resolved at the server's reply, before the feed confirms the call, to move on at once (open a created row). Until a call settles, its optimistic edit also shows on subsets of its entity that load meanwhile, and stays until their next answer after it settled (or the settle timeout), so a page opened on a created row shows it while a lagging read model catches up.
