---
"@lowalch/tanstack-db": patch
"@highalch/story": patch
"@highalch/tanstack-db": patch
"@highalch/alchemy-domain": patch
"@highalch/xstate": patch
"@highalch/screen": patch
"@highalch/takumi": patch
"@highalch/tanstack-form": patch
"@highalch/tanstack-offline": patch
"@highalch/explore": patch
"@highalch/stream": patch
"@highalch/studio": patch
---

**Breaking:** the `rejected` collection of `@lowalch/tanstack-db/offline` and its `Rejection` type are removed. Rejections are handled where the call is made, with TanStack DB's own `Transaction`, and a reload no longer loses them:

- A call refused in the browser returns a transaction that has already failed: `tx.state === "failed"`, with the typed rejection in `tx.error.error`.
- A rejection from the server rejects `tx.when("settled")` with the original typed instance, online, queued offline and after reconnecting.
- New: `restored(db, listener)` from `@lowalch/tanstack-db/offline` gives the calls a reload restored, for the page whose transactions went with the reload. The listener receives each restored `Call` with a promise that settles as the original call's transaction would have: it resolves when the replay settles on the server, and rejects with the original typed rejection (or `LowAlch.Defect`) when it is rejected for good. It receives the calls restored already, settled or not, and each one restored later (restoration follows reading storage, and a tab that takes over as the leader), until the returned function is called.

Fixed: an `onRejected` branch keyed by `anyOf(...)` did not run unless the handlers also had `orElse`. It now runs as `match` would.
