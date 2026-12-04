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

`rejected` of `@lowalch/tanstack-db/offline` now keeps every stored call that is rejected for good (a typed Domain rejection or a defect, never a retried transport failure), with its original error: calls replayed after a reload, as before, and calls made in this session, whether queued while offline or sent at once while online. An app no longer has to await each transaction's `when("settled")` to collect its rejections.

- A call whose own `onRejected` (from the call or from `.with`) has a branch for the rejection, by its tag, an `anyOf` key or `orElse`, is not kept: its handler already showed it. A defect is never handled, so it is always kept.
- Calls the queue did not store are not kept: a client whose storage is unavailable, and a tab that does not lead, send their calls at once.
- The queue behind `offline()` is told, with each call, which rejections the call's own `onRejected` handles (`Queue.send`'s second argument).
- Fixed: an `onRejected` branch keyed by `anyOf(...)` did not run unless the handlers also had `orElse`. It now runs as `match` would.

`@highalch/tanstack-offline`'s stories can assert the queue's `rejected` rows with `Db.then(rejected, rows)`.
