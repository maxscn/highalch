---
"@lowalch/tanstack-db": patch
---

A subset's first answer no longer waits for this client's recent writes (`atLeast`). A list or record opened right after a write, such as the record of a just-created row, shows at once with the client's kept and held rows. If the client has recent writes, a waiting ask follows to bring the caught-up answer. Re-asks of subsets that already show an answer keep waiting as before.
