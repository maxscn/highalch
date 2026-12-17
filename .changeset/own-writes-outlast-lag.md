---
"@lowalch/tanstack-db": patch
---

A client's own writes no longer revert while a read model lags the feed. Once the feed delivers a change of a command this client sent, the subsets that show the row keep the change over stale answers, including the end of corrections and explicit reloads, until an answer holds it. This applies in both settle modes and is capped at six settle timeouts. A query-decided subset whose answer leaves the row out still lets that answer win when its corrections end. Other clients' changes are unchanged.
