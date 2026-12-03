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

Support `@alchemy.run/domain` 2.0.0-beta.88 and `effect` 4.2.0, which the peer dependencies now require (`@effect/atom-react` 4.2 for `@highalch/screen`).

alchemy beta.88 removed `Command.target`: a command's input names the aggregate instance it addresses, and the aggregate's `keyOf` reads it. LowAlch follows it:

- A call still passes the input only, and LowAlch sends it with `consistency: "eventual"` (it settles through the feed). Local prediction finds the instance through the aggregate's `keyOf`.
- LowAlch's own target declarations are gone: the `Rows` entity's `target`, the `target` option of `inserts`, `updates`, `deletes`, `edits` and `sends`, and `LowAlch.command(Cmd, { target })` (now `LowAlch.command(Cmd)`). Delete them and give the command's input the instance's id instead. The `TargetFn`, `TargetOf` and `CommandOptions` types are removed.
- An `inserts` call may leave out the input's field named like the row key: it is sent with the created key there. The created key defaults to that field when the call passes it, else a fresh id, as before.
- `CommandIdReused` and `ConsistencyTimeout`, which every beta.88 command declares, are not among a command's typed errors (`ErrorOf`): LowAlch never reuses a command id or asks for strong consistency, so either one reaching a call fails as a `LowAlch.Defect`.
- A stored offline call no longer holds a `target`.

`Alchemy.remote(command)` takes the command alone, as alchemy's `Story.when(command)` does, and `Alchemy.from(Story.when(command))` runs beta.88's `When` step.
