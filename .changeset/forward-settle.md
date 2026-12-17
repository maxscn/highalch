---
"@highalch/alchemy-domain": patch
---

Story clients take every LowAlch client setting: `settle` (`Alchemy.memory(options, { settle: "commit" })`, `Alchemy.connect({ settle: "commit" })`) and `context` now reach `LowAlch.make`, so a story's clients settle calls as the app's do.
