---
"@lowalch/tanstack-db": patch
---

Reply confirmation now tracks delivery per entity: an entity whose feed entry arrives after the reply still shows the reply's changes. A command whose own entity does not map its aggregate directly settles through the feed.
