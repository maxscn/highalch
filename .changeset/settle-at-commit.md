---
"@lowalch/tanstack-db": patch
---

Add the client setting `settle: "commit"`: a call settles `Committed` at the server's reply, as Domain commits it, instead of when the feed delivers its change. The rows its optimistic edit left stay shown as saved rows (`$hasPendingWrites: false`) in the loaded subsets of its entity, in those that load later, and in place of a first answer that fails while the read model catches up, until the feed confirms the call or the settle timeout passes; the subsets still holding them then ask their query again. A created row stays shown over answers that leave it out until one holds it (at most six settle timeouts). The default, `settle: "feed"`, is unchanged.
