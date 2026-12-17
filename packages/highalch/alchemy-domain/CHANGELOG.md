# @highalch/alchemy-domain

## 0.0.19

### Patch Changes

- Updated dependencies [f35d18c]
- Updated dependencies [a53a56c]
  - @lowalch/tanstack-db@0.0.19
  - @highalch/story@0.0.19
  - @highalch/tanstack-db@0.0.19
  - @highalch/tanstack-offline@0.0.19

## 0.0.18

### Patch Changes

- Updated dependencies [80d60e6]
  - @lowalch/tanstack-db@0.0.18
  - @highalch/story@0.0.18
  - @highalch/tanstack-db@0.0.18
  - @highalch/tanstack-offline@0.0.18

## 0.0.17

### Patch Changes

- Updated dependencies [94f4e5d]
  - @lowalch/tanstack-db@0.0.17
  - @highalch/story@0.0.17
  - @highalch/tanstack-db@0.0.17
  - @highalch/tanstack-offline@0.0.17

## 0.0.16

### Patch Changes

- e5467eb: A command replying with `LowAlch.Events(...)` is now recognised when its domain package and the app's client resolve different copies of `@lowalch/tanstack-db` (package-manager peer variants). Before, such a call silently fell back to settling at the feed, or, with `settle: "commit"`, to keeping its optimistic rows. `Alchemy.noFlickerBack` judges each command only until the next command on the same row starts.
- Updated dependencies [e5467eb]
  - @lowalch/tanstack-db@0.0.16
  - @highalch/story@0.0.16
  - @highalch/tanstack-db@0.0.16
  - @highalch/tanstack-offline@0.0.16

## 0.0.15

### Patch Changes

- 4ab0199: With `settle: "commit"`, a call whose change the feed delivered before its reply no longer keeps its optimistic row over the feed's row. `Alchemy.noFlickerBack` accepts a commit-settling client's own row shown as saved until the feed's row arrives, and flags it if it shows again after that.
- Updated dependencies [4ab0199]
  - @lowalch/tanstack-db@0.0.15
  - @highalch/story@0.0.15
  - @highalch/tanstack-db@0.0.15
  - @highalch/tanstack-offline@0.0.15

## 0.0.14

### Patch Changes

- Updated dependencies [f3aa80c]
  - @lowalch/tanstack-db@0.0.14
  - @highalch/story@0.0.14
  - @highalch/tanstack-db@0.0.14
  - @highalch/tanstack-offline@0.0.14

## 0.0.13

### Patch Changes

- f317749: Story clients take every LowAlch client setting: `settle` (`Alchemy.memory(options, { settle: "commit" })`, `Alchemy.connect({ settle: "commit" })`) and `context` now reach `LowAlch.make`, so a story's clients settle calls as the app's do.
- @highalch/story@0.0.13
  - @highalch/tanstack-db@0.0.13
  - @highalch/tanstack-offline@0.0.13
  - @lowalch/tanstack-db@0.0.13

## 0.0.12

### Patch Changes

- Updated dependencies [4f01619]
  - @lowalch/tanstack-db@0.0.12
  - @highalch/story@0.0.12
  - @highalch/tanstack-db@0.0.12
  - @highalch/tanstack-offline@0.0.12

## 0.0.11

### Patch Changes

- Updated dependencies [f7cef86]
  - @lowalch/tanstack-db@0.0.11
  - @highalch/story@0.0.11
  - @highalch/tanstack-db@0.0.11
  - @highalch/tanstack-offline@0.0.11

## 0.0.10

### Patch Changes

- Updated dependencies [02ef4aa]
- Updated dependencies [3589cbd]
  - @lowalch/tanstack-db@0.0.10
  - @highalch/story@0.0.10
  - @highalch/tanstack-db@0.0.10
  - @highalch/tanstack-offline@0.0.10

## 0.0.9

### Patch Changes

- Updated dependencies [edacd78]
  - @lowalch/tanstack-db@0.0.9
  - @highalch/story@0.0.9
  - @highalch/tanstack-db@0.0.9
  - @highalch/tanstack-offline@0.0.9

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
  - @lowalch/tanstack-db@0.0.8
  - @highalch/story@0.0.8
  - @highalch/tanstack-db@0.0.8
  - @highalch/tanstack-offline@0.0.8

## 0.0.7

### Patch Changes

- 2984313: Screens and machines reach the data layer through `Data`, an interface of `@highalch/story` (`connect`, `mount`, `run`, `runs`) a host provides through its `adapters`, instead of importing `@highalch/tanstack-db`. `Db.data` is TanStack DB's (`Story.local({ adapters: [Db.data] })`), and `Alchemy.memory` includes it. Without one, a screen mounts its element as is and a running machine fails naming its step. A host's adapters may now read the story's stage. **Breaking:** a machine step's `(read) => …` takes a reader, as a rule yields it: `read(Db.rows(source))` instead of `read(source)`.
- 9490c37: A read can follow a served view or stream: `LowAlch.read(Query).follows(View, (input) => key)` asks the query again whenever that view changes at the key, so a subset can hold rows its entity's feed cannot place (shared with the reader, visible to a group) while the query's handler stays the one place that decides who may read. The story kit waits for a followed read to connect and to catch up (a wire counts a served `watch` until its first value), and a step now settles the world the first time it reads a source a rule's reader had opened.
- 2e88285: Each integration is its own package, and the story runner no longer knows alchemy. `@highalch/story` is the runner, world and rules, depending on effect only; its host interface has no Domain types (`Story.local()` hosts nothing, for clients that sync nothing). `Db` moves to `@highalch/tanstack-db`, `Machine` to `@highalch/xstate`, `Screen` to `@highalch/screen`, `Takumi` to `@highalch/takumi`, and `Form` with the `highalch()` Vite plugin to `@highalch/tanstack-form` (`./vite`). `@highalch/alchemy-domain` holds what knows alchemy: `Alchemy.memory` (the Domain in memory with LowAlch clients, formerly `LowAlchDb.memory`), `Alchemy.given`, `Alchemy.remote(ref, command)`, `Alchemy.from` (formerly `Story.alchemy`), and LowAlch's `reload`, feed entries, feed rules and view helpers. **Breaking:** the `@highalch/story/*` entries are gone; `Story.given`, `Story.memory`, `Story.alchemy` and `LowAlchDb` move to `Alchemy`; `Story.remote` keeps only its `(label, (api) => …)` form.
- 3f90ad8: Offline in stories. The new `@highalch/tanstack-offline` (`Offline`) gives a story the stored queue, tabs and network of apps on TanStack DB's offline transactions: `Offline.memory()` in the story's `adapters`, `Offline.down()` and `Offline.up()`, the readers `Offline.queued()` and `Offline.online()`, and `Offline.rules`. `@highalch/story` takes `adapters` in a story's options, added to its host's. `Db.restart()` closes the scope's client as a reloading tab does; the next step opens a new one. `@highalch/alchemy-domain` makes its LowAlch clients with a durable queue on the story's devices when `Offline.memory()` is provided.
- Updated dependencies [2984313]
- Updated dependencies [64b1e69]
- Updated dependencies [d717c4e]
- Updated dependencies [52b54c1]
- Updated dependencies [9490c37]
- Updated dependencies [0708bfd]
- Updated dependencies [2e88285]
- Updated dependencies [6fd88c3]
- Updated dependencies [9479398]
- Updated dependencies [be0fdd5]
- Updated dependencies [621faf5]
- Updated dependencies [912e879]
- Updated dependencies [3f90ad8]
- Updated dependencies [d912805]
  - @highalch/story@0.0.7
  - @highalch/tanstack-db@0.0.7
  - @lowalch/tanstack-db@0.0.7
  - @highalch/tanstack-offline@0.0.7
