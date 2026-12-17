# @highalch/tanstack-db

Versions up to 0.0.5 were named `@highalch/db`.

## 0.0.19

### Patch Changes

- f35d18c: A subset's first answer no longer waits for this client's recent writes (`atLeast`). A list or record opened right after a write, such as the record of a just-created row, shows at once with the client's kept and held rows. If the client has recent writes, a waiting ask follows to bring the caught-up answer. Re-asks of subsets that already show an answer keep waiting as before.
- a53a56c: New `recent` setting, for example `recent: sessionStorage`. With it, a client keeps its recent writes across a reload for six settle timeouts: the commits its queries wait for (`atLeast`), the commands whose feed entries are its own, and the rows its creates left. A page reloaded right after a create shows the created row at once, even while the read model lags, and its next answers wait for the write. A restored row shows only in subsets whose query waits (`waitsFor`), and only where no answer holds that row yet, so it never covers a newer row from the server. The first answer that waited for the client's writes ends it, so a row deleted meanwhile, by this client or another, does not come back. Without `recent`, nothing changes.

## 0.0.18

### Patch Changes

- 80d60e6: Read-your-writes, as Alchemy's Effect UI adapter does it. The client keeps the commits of its commands from the last six settle timeouts (newest per stream, at most 32 streams) and passes them as `atLeast` on every ask of a query that declares `waitsFor`. The server then answers only once those read models hold this client's writes. A `ConsistencyTimeout` reports no error: rows and holds stay, and the subset asks again after a settle timeout or its next request.

## 0.0.17

### Patch Changes

- 94f4e5d: A client's own writes no longer revert while a read model lags the feed. Once the feed delivers a change of a command this client sent, the subsets that show the row keep the change over stale answers, including the end of corrections and explicit reloads, until an answer holds it. This applies in both settle modes and is capped at six settle timeouts. A query-decided subset whose answer leaves the row out still lets that answer win when its corrections end. Other clients' changes are unchanged.

## 0.0.16

### Patch Changes

- e5467eb: A command replying with `LowAlch.Events(...)` is now recognised when its domain package and the app's client resolve different copies of `@lowalch/tanstack-db` (package-manager peer variants). Before, such a call silently fell back to settling at the feed, or, with `settle: "commit"`, to keeping its optimistic rows. `Alchemy.noFlickerBack` judges each command only until the next command on the same row starts.

## 0.0.15

### Patch Changes

- 4ab0199: With `settle: "commit"`, a call whose change the feed delivered before its reply no longer keeps its optimistic row over the feed's row. `Alchemy.noFlickerBack` accepts a commit-settling client's own row shown as saved until the feed's row arrives, and flags it if it shows again after that.

## 0.0.14

### Patch Changes

- f3aa80c: With `settle: "commit"`, a create under a provisional key (one its input does not carry in its key field, so the server names the row) settles at the feed instead of keeping its pending row as a saved one: the feed's row, under the server's key, replaces it without a duplicate.

## 0.0.13

No changes in this release.

## 0.0.12

### Patch Changes

- 4f01619: Add the client setting `settle: "commit"`: a call settles `Committed` at the server's reply, as Domain commits it, instead of when the feed delivers its change. The rows its optimistic edit left stay shown as saved rows (`$hasPendingWrites: false`) in the loaded subsets of its entity, in those that load later, and in place of a first answer that fails while the read model catches up, until the feed confirms the call or the settle timeout passes; the subsets still holding them then ask their query again. A created row stays shown over answers that leave it out until one holds it (at most six settle timeouts). The default, `settle: "feed"`, is unchanged.

## 0.0.11

### Patch Changes

- f7cef86: Add `command.receipt(input)` and `LowAlch.receipt(transaction)`: a promise of `Receipt | E` resolved at the server's reply, before the feed confirms the call, to move on at once (open a created row). Until a call settles, its optimistic edit also shows on subsets of its entity that load meanwhile, and stays until their next answer after it settled (or the settle timeout), so a page opened on a created row shows it while a lagging read model catches up.

## 0.0.10

### Patch Changes

- 02ef4aa: Confirm from the reply's events: a command replying with `LowAlch.Events(...)` (answered by `LowAlch.replied`) settles at the reply and shows its changes in every entity on its feed, removals included. `confirm` is removed.
- 3589cbd: Reply confirmation now tracks delivery per entity: an entity whose feed entry arrives after the reply still shows the reply's changes. A command whose own entity does not map its aggregate directly settles through the feed.

## 0.0.9

### Patch Changes

- edacd78: Add `confirm` to `inserts` and `updates`: a command whose reply carries the row settles `Committed` at the reply (`null` settles through the feed). The replied row is written to the loaded subsets and held against older feed entries until the feed delivers the command or `settleTimeout` passes.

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

## 0.0.7

### Patch Changes

- 64b1e69: Explorations are deterministic tests, with discovery as an explicit option. `Explore.run` replays a committed corpus first, then every sequence up to `depth` (checked) and fixed-seed walks (`sample`, renamed from `walks`); `discover` adds walks from a fresh seed and keeps what they find in the corpus. A failure is confirmed on two replays (else `ExploreFlaky`), a run that checked less than it says throws `ExploreIncomplete` unless `allow` names it, the real clock is refused, and the run returns its coverage and a report. Sampled form values are seeded by name.
- 9490c37: A read can follow a served view or stream: `LowAlch.read(Query).follows(View, (input) => key)` asks the query again whenever that view changes at the key, so a subset can hold rows its entity's feed cannot place (shared with the reader, visible to a group) while the query's handler stays the one place that decides who may read. The story kit waits for a followed read to connect and to catch up (a wire counts a served `watch` until its first value), and a step now settles the world the first time it reads a source a rule's reader had opened.
- 0708bfd: Durable offline command calls: `LowAlch.make({ ..., offline: offline() })` with `offline` from the new `@lowalch/tanstack-db/offline` entry, built on TanStack DB's `@tanstack/offline-transactions` 1.2.0 (an optional peer). A call is stored as data (declaration, target, encoded input, `commandId`) before it is sent, sent in order by the leader tab, retried while the transport fails and replayed with the same `commandId` after a reload, where its optimistic edit shows again on the subsets that load. A typed rejection is permanent and reaches `when("settled")` as the original instance. The entry also exports three collections of the client for stock `useLiveQuery`: `calls` (the queue), `status` (`online`, `queued`, `leader`, `durable`) and `rejected` (calls rejected while replayed after a reload). Without the option nothing changes.
- 2e88285: Each integration is its own package, and the story runner no longer knows alchemy. `@highalch/story` is the runner, world and rules, depending on effect only; its host interface has no Domain types (`Story.local()` hosts nothing, for clients that sync nothing). `Db` moves to `@highalch/tanstack-db`, `Machine` to `@highalch/xstate`, `Screen` to `@highalch/screen`, `Takumi` to `@highalch/takumi`, and `Form` with the `highalch()` Vite plugin to `@highalch/tanstack-form` (`./vite`). `@highalch/alchemy-domain` holds what knows alchemy: `Alchemy.memory` (the Domain in memory with LowAlch clients, formerly `LowAlchDb.memory`), `Alchemy.given`, `Alchemy.remote(ref, command)`, `Alchemy.from` (formerly `Story.alchemy`), and LowAlch's `reload`, feed entries, feed rules and view helpers. **Breaking:** the `@highalch/story/*` entries are gone; `Story.given`, `Story.memory`, `Story.alchemy` and `LowAlchDb` move to `Alchemy`; `Story.remote` keeps only its `(label, (api) => …)` form.
- 9479398: A command can be decided on the client before it is sent. Give the `Rows` entity `state: (row) => aggregateState` and the client `context` (`LowAlch.make({ ..., context })`, what the commands' middleware provides), and each call runs the aggregate's own `decide` through alchemy's `Aggregate.predict`: a rejection refuses the call at once with the Domain's typed rejection (no optimistic edit, nothing sent), and accepted events give the optimistic rows through the entity's own `on`. Without `state` nothing changes. `Writer`, `WriterInput` and `WriterPayload` are now exported from the root and `./server`, so a package that publishes declarations can export a `Rows` entity with its inferred type.
- be0fdd5: Screens take their engines as pipe steps, and can be laid out for rules. Breaking: `Screen.make({ css, width, height })` mounts and checks a component only; `.pipe(Takumi.frames({ baselines, output, update }))` gives it frames (replacing the `painter`, `baselines`, `output` and `update` options and `Takumi.layer()`), and `.pipe(Takumi.layout())` gives it a layout engine (the `LayoutOf` service, beside `PainterOf`). A screen has only the steps and readers its engines give: `shot` and `render(element, { every })` with frames, `Card.layout()` with a layout engine. `Card.layout()` is a rule reader of every element's box, and `Screen.overflowing(layout)` lists what spills out of its box, named by element (`section.card > h1.title: text "WWWW…" runs 788px past its right edge`), honouring `overflow` from the computed style. `Form.typing` now tries a string field's longest accepted value (`Schema.isMaxLength(n)`) before its seeded samples, so an exploration reaches a field's declared edge.
- 621faf5: Stories get one namespace per adapter and a runner that knows none of them. `@highalch/story` keeps the runner and the Domain's steps (`given`, `remote`, transport faults, time). Data steps move to `Db` (`@highalch/tanstack-db`), with `Db.then` replacing `shows` and `state`, and work on plain TanStack DB clients; `Alchemy` (`@highalch/alchemy-domain`) makes them LowAlch clients (`Alchemy.memory(...)`) and adds `reload(Rows)`, feed entries, the feed invariants and the view helpers. Adapters are Effect Layers built once per story run (`stage.use`). Screens take a painter Layer (`Takumi.layer()` from `@highalch/takumi`) and keep baselines per painter; the screen helpers are a `Screen` object.
- 912e879: Rules, explorations and forms. `Story.rule("a sentence", function* ({ step }) { … }, { at })` replaces invariants (`story.with({ rules })`, `Db.rules`, `Alchemy.rules`), checked after every step, at rest or at the end. A rule yields what it reads, when it gets there (`yield* Db.rows(list)`, `Db.commands`, `Machine.snapshot`, `Form.state`, `Form.all`; `yield* Story.before(reader)` for its value at the previous check), and a failure lists each read by name. `Explore.run` (`@highalch/explore`) tries every sequence of up to `depth` moves of its sources (then seeded walks), captures nothing while exploring, and on a failure shrinks the sequence and replays it once with a trace and frames, as a story to paste. `story.with({ trace: true })` keeps a reviewed text snapshot of a story. `@highalch/tanstack-form` (`Form`) types into and submits the app's own `formOptions` forms, found through the `highalch()` Vite plugin (`@highalch/tanstack-form/vite`) with no wiring in the app, and `Form.typing` makes typing an exploration's source. Commands the app sends itself are recorded like a story's own.
- d912805: `Committed` now means the loaded subsets hold the change. A command that no feed can confirm (a client with `live: false`, or a feed that failed for good) settles `Unconfirmed` at the server's reply and reloads the entity's loaded subsets itself, instead of settling `Committed` with stale rows. With no subset of the entity loaded it still settles `Committed`. **Changed behaviour:** `onCommitted`, `effect` and `result` of such a command receive `Unconfirmed` where they received `Committed`.

## 0.0.6

### Patch Changes

- c4c693e: `command.result(input)` is a promise again: await it for `Committed | Unconfirmed | E` where there is no Effect, such as a React transition or a form's submit. It never rejects for a typed error; a defect rejects, as does a call on a closing or closed client. Breaking: it is no longer an Effect, so drop the `Effect.runPromise` around it; Effect code uses `command.effect(input)`, with the typed error in the error channel.
- 0fafb1b: A `.where` or `.one` rule may read only what the entity's rows have. The feed gives a rule the entity's own rows, so a rule over rows that `.rows(...)` widened with extra fields compiled and then read `undefined`; it is now a type error on that declaration. A query whose answer is an array or `null` is accepted as a bare query.
- c683be6: Move the core to the LowAlch scope: `@highalch/db` is now `@lowalch/tanstack-db` (with the same `/server`, `/react`, `/xstate` and `/internal` entries), and its namespace and error messages say `LowAlch` instead of `HighAlch`. `@highalch/story` keeps its name. The API is otherwise unchanged.

## 0.0.5

### Patch Changes

- 4f06048: Declare entity reads with the typed `read(Query)` builder. A bare Domain query remains valid.

  Breaking: Replace the standalone declaration helpers with these chains:

  - `all(Q)` → `read(Q).all()`
  - `where(Q, rule)` → `read(Q).where(rule)`
  - `one(Q, rule)` → `read(Q).one(rule)`
  - `entries(Q, select)` → `read(Q).rows(select)`
  - `where(entries(Q, select), rule)` → `read(Q).rows(select).where(rule)`

  The exported `Membership` and `Entries` classes are removed. Use the builder to create
  declarations and `QuerySpec` to type a declaration value.

- c5fd50a: Fix client shutdown so unanswered commands roll back at the deadline even if the endpoint
  keeps running, paced transactions roll back immediately, and new reads on a closing client
  fail with a `HighAlch.Defect`. A subscriber that throws during a rollback no longer stops the shutdown. Await the last feed's finalizer on subset cleanup. Run all
  endpoints in the configured runtime context and honor explicit reloads on non-live clients.

## 0.0.4

### Patch Changes

- 46a873d: Let bare and `entries` queries decide subset membership and re-ask after a burst of feed changes.
  Use `all(Query)` for a whole list that follows the feed directly. Use `where(entries(Query, select), rule)`
  in place of `entries(Query, select, rule)`. Give each query one declaration per entity and use a
  bare query or `entries` for a cursor page. Conflicting declarations and `all` on a paged query
  now fail at declaration. The exported `Entries` class no longer takes or holds a rule.

  Subset loads, feed reconnects and command settlement run on Effect. Replace retry callbacks
  with Effect schedules filtered by typed errors. Replace custom timers with an Effect `Clock`.
  Run `HighAlch.close(db)` and `command.result(input)` as Effects. `HighAlch.layer(config)` provides
  a scoped client under `HighAlch.Client`, and `HighAlch.make(config)` still returns the client
  synchronously. The story kit's `retryTransport` is now a schedule.

  Closing a client rejects new commands immediately. Commands with a server reply settle as usual.
  If a reply is still outstanding after `settleTimeout` from the start of close, HighAlch interrupts
  the call and rolls back the transaction with a HighAlch error.

## 0.0.3

### Patch Changes

- 960b8fd: Stories reach the machine a mounted component reads through atoms: `Machine.mounted(atoms)` enters the actor of `createActorAtoms` as a running machine, `Screen.render` mounts under the story's atom registry, and the commands of machines there run on the story's client, recorded. `Screen.check(label, (container) => …)` asserts on the mounted DOM. Breaking: the XState peers are now `xstate` 6.0.0-beta.3 and `@xstate/effect` 1.0.0-beta.2, where an invoked command's `onError` receives an `EffectFailure`; read the typed rejection with the new `rejection(event.error)` from `@highalch/db/xstate`. `@highalch/story/screen` needs the new optional peer `@effect/atom-react`.

## 0.0.2

### Patch Changes

- 9831869: Paced updates send the row key and only the fields the merged calls changed, and a result whose field is an open record keeps its typed errors in `match`.
- 49d16de: Add `HighAlch.Suspend`, a `match` `Loading` handler that suspends a stock `useLiveQuery` read to the nearest `<Suspense>` while typed errors stay branches.

## 0.0.1

### Patch Changes

- First release published from CI: MIT licence, public access, and peer ranges for effect, React, happy-dom and takumi.
