# @highalch/tanstack-offline

## 0.0.19

### Patch Changes

- @highalch/story@0.0.19
  - @highalch/tanstack-db@0.0.19

## 0.0.18

### Patch Changes

- @highalch/story@0.0.18
  - @highalch/tanstack-db@0.0.18

## 0.0.17

### Patch Changes

- @highalch/story@0.0.17
  - @highalch/tanstack-db@0.0.17

## 0.0.16

### Patch Changes

- @highalch/story@0.0.16
  - @highalch/tanstack-db@0.0.16

## 0.0.15

### Patch Changes

- @highalch/story@0.0.15
  - @highalch/tanstack-db@0.0.15

## 0.0.14

### Patch Changes

- @highalch/story@0.0.14
  - @highalch/tanstack-db@0.0.14

## 0.0.13

### Patch Changes

- @highalch/story@0.0.13
  - @highalch/tanstack-db@0.0.13

## 0.0.12

### Patch Changes

- @highalch/story@0.0.12
  - @highalch/tanstack-db@0.0.12

## 0.0.11

### Patch Changes

- @highalch/story@0.0.11
  - @highalch/tanstack-db@0.0.11

## 0.0.10

### Patch Changes

- @highalch/story@0.0.10
  - @highalch/tanstack-db@0.0.10

## 0.0.9

### Patch Changes

- @highalch/story@0.0.9
  - @highalch/tanstack-db@0.0.9

## 0.0.8

### Patch Changes

- 0048a90: Support `@alchemy.run/domain` 2.0.0-beta.88 and `effect` 4.2.0, which the peer dependencies now require (`@effect/atom-react` 4.2 for `@highalch/screen`).

  alchemy beta.88 removed `Command.target`: a command's input names the aggregate instance it addresses, and the aggregate's `keyOf` reads it. LowAlch follows it:

  - A call still passes the input only, and LowAlch sends it with `consistency: "eventual"` (it settles through the feed). Local prediction finds the instance through the aggregate's `keyOf`.
  - LowAlch's own target declarations are gone: the `Rows` entity's `target`, the `target` option of `inserts`, `updates`, `deletes`, `edits` and `sends`, and `LowAlch.command(Cmd, { target })` (now `LowAlch.command(Cmd)`). Delete them and give the command's input the instance's id instead. The `TargetFn`, `TargetOf` and `CommandOptions` types are removed.
  - An `inserts` call may leave out the input's field named like the row key: it is sent with the created key there. The created key defaults to that field when the call passes it, else a fresh id, as before.
  - `CommandIdReused` and `ConsistencyTimeout`, which every beta.88 command declares, are not among a command's typed errors (`ErrorOf`): LowAlch never reuses a command id or asks for strong consistency, so either one reaching a call fails as a `LowAlch.Defect`.
  - A stored offline call no longer holds a `target`.

  `Alchemy.remote(command)` takes the command alone, as alchemy's `Story.when(command)` does, and `Alchemy.from(Story.when(command))` runs beta.88's `When` step.

- Updated dependencies [0048a90]
  - @highalch/story@0.0.8
  - @highalch/tanstack-db@0.0.8

## 0.0.7

### Patch Changes

- 3f90ad8: Offline in stories. The new `@highalch/tanstack-offline` (`Offline`) gives a story the stored queue, tabs and network of apps on TanStack DB's offline transactions: `Offline.memory()` in the story's `adapters`, `Offline.down()` and `Offline.up()`, the readers `Offline.queued()` and `Offline.online()`, and `Offline.rules`. `@highalch/story` takes `adapters` in a story's options, added to its host's. `Db.restart()` closes the scope's client as a reloading tab does; the next step opens a new one. `@highalch/alchemy-domain` makes its LowAlch clients with a durable queue on the story's devices when `Offline.memory()` is provided.
- Updated dependencies [2984313]
- Updated dependencies [64b1e69]
- Updated dependencies [d717c4e]
- Updated dependencies [52b54c1]
- Updated dependencies [9490c37]
- Updated dependencies [2e88285]
- Updated dependencies [6fd88c3]
- Updated dependencies [be0fdd5]
- Updated dependencies [621faf5]
- Updated dependencies [912e879]
- Updated dependencies [3f90ad8]
  - @highalch/story@0.0.7
  - @highalch/tanstack-db@0.0.7
