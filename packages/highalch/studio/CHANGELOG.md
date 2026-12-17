# @highalch/studio

## 0.0.19

### Patch Changes

- @highalch/stream@0.0.19

## 0.0.18

### Patch Changes

- @highalch/stream@0.0.18

## 0.0.17

### Patch Changes

- @highalch/stream@0.0.17

## 0.0.16

### Patch Changes

- @highalch/stream@0.0.16

## 0.0.15

### Patch Changes

- @highalch/stream@0.0.15

## 0.0.14

### Patch Changes

- @highalch/stream@0.0.14

## 0.0.13

### Patch Changes

- @highalch/stream@0.0.13

## 0.0.12

### Patch Changes

- @highalch/stream@0.0.12

## 0.0.11

### Patch Changes

- @highalch/stream@0.0.11

## 0.0.10

### Patch Changes

- @highalch/stream@0.0.10

## 0.0.9

### Patch Changes

- @highalch/stream@0.0.9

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
  - @highalch/stream@0.0.8

## 0.0.7

### Patch Changes

- b6b62e9: Bundle an offline viewer with `highalch studio`. Open the local link to follow exploration
  shards, painted screens, steps and shrunk failures. Pass `--open` to launch the viewer or
  `--no-frames` to stream without painted screens.
- f39d44a: The stream goes over one WebSocket per session: events in batches and frames as binary messages, in order, acknowledged by the app and sent again after a reconnect. Opening a session is still the one request carrying the ingest token (or GitHub OIDC); the socket carries the session's token as a subprotocol. `@highalch/studio` adds `highalch studio [--concurrency n] -- <test command>`: a relay on 127.0.0.1 that receives the stream and passes it to https://studio.highalch.dev in the browser, so a run is watched live with nothing sent to a server; it checks Host, Origin and a token on every request.
- Updated dependencies [d717c4e]
- Updated dependencies [52b54c1]
- Updated dependencies [6fd88c3]
- Updated dependencies [f39d44a]
  - @highalch/stream@0.0.7
