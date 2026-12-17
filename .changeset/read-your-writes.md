---
"@lowalch/tanstack-db": patch
---

Read-your-writes, as Alchemy's Effect UI adapter does it. The client keeps the commits of its commands from the last six settle timeouts (newest per stream, at most 32 streams) and passes them as `atLeast` on every ask of a query that declares `waitsFor`. The server then answers only once those read models hold this client's writes. A `ConsistencyTimeout` reports no error: rows and holds stay, and the subset asks again after a settle timeout or its next request.
