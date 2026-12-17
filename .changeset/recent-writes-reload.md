---
"@lowalch/tanstack-db": patch
---

New `recent` setting, for example `recent: sessionStorage`. With it, a client keeps its recent writes across a reload for six settle timeouts: the commits its queries wait for (`atLeast`), the commands whose feed entries are its own, and the rows its creates left. A page reloaded right after a create shows the created row at once, even while the read model lags, and its next answers wait for the write. A restored row shows only where no answer holds that row yet, so it never covers a newer row from the server. Without `recent`, nothing changes.
