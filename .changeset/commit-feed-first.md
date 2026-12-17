---
"@lowalch/tanstack-db": patch
"@highalch/alchemy-domain": patch
---

With `settle: "commit"`, a call whose change the feed delivered before its reply no longer keeps its optimistic row over the feed's row. `Alchemy.noFlickerBack` accepts a commit-settling client's own row shown as saved until the feed's row arrives, and flags it if it shows again after that.
