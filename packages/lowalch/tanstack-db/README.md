# @lowalch/tanstack-db

Makes an [alchemy Domain](https://alchemy.run/domain) sync into TanStack DB 1.0 collections, with
typed errors taken from the Domain definitions and no plumbing at call sites. Reads are stock
TanStack DB `useLiveQuery`; writes are native TanStack DB transactions; states are rendered with
`match`. The package knows nothing about the application: the Api, its transport and the scope
(an account, say) are supplied by the app.

| Entry point                     | What                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| `@lowalch/tanstack-db`          | The whole client-side API, React-free. Import it as `LowAlch`.                          |
| `@lowalch/tanstack-db/server`   | `Feed`, `Rows`, `Projection`, `upserted`, `removed`: only alchemy Domain and Effect     |
| `@lowalch/tanstack-db/react`    | `Provider`: the scope's client for `useLiveQuery` and commands                          |
| `@lowalch/tanstack-db/xstate`   | `invoke(command)`, `mark`, `commandOf`, `Runner`; needs `xstate` and `@xstate/effect`   |
| `@lowalch/tanstack-db/internal` | Unstable seams for `@highalch/story` (clock, connection, state constructors); no semver |

```ts
import * as LowAlch from "@lowalch/tanstack-db";
```

Peer dependencies: `effect` 4.2.0, `@alchemy.run/domain` 2.0.0-beta.88, `@tanstack/db` and
`@tanstack/react-db` 1.0.0-rc.1.5, `react` 19.2.7; optional `xstate` 6.0.0-beta.3 and
`@xstate/effect` 1.0.0-beta.2 (only for `@lowalch/tanstack-db/xstate`).

## Server: one feed per scope, one entity per row type, one projection

The server side is alchemy's own primitives: a **`Domain.Stream`** per scope (for example per
account), a keyed, replayable, append-only log, written by exactly one **`Domain.Projection`**.
One feed carries the row changes of several entities.

```ts
import * as LowAlch from "@lowalch/tanstack-db/server";

// The feed: one stream per account. Its reads are guarded like any stream's.
export class RecordChanges extends LowAlch.Feed("RecordChanges", {
  scope: AccountKey, // a string Schema: the stream's (and its projection's) key
  middleware: [Session], // optional
  rejects: [NotMember], // optional: typed read rejections
}) {}

// A reader reads only its own scope: the feed's Layer (`validate`).
export const RecordChangesLive = RecordChanges.readers({
  scope: Effect.map(CurrentMember, (member) => member.account), // the reader's own scope
  reject: () => new NotMember(),
});

// One entity on the feed.
export class CustomerRows extends LowAlch.Rows("CustomerRows", {
  feed: RecordChanges,
  row: Customer, // the row schema
  key: "CustomerId", // its key field (a string)
  from: [CustomerRecord], // aggregates or views
  scope: ({ event }) => event.account, // the feed (scope) an event belongs to
  on: {
    CustomerCreated: (event) => LowAlch.upserted(event.customer),
    CustomerChanged: (event) => LowAlch.upserted(event.customer),
    CustomerDeleted: (event) => LowAlch.removed(event.CustomerId),
  },
}) {}

// The feed's one writer, built from its entities: adding an entity is one line here.
export class RecordChangesWriter extends LowAlch.Projection("RecordChanges", {
  feed: RecordChanges,
  entities: [CustomerRows, MessageRows],
}) {}

// The model lists the stream and the projection; its layer gets their Layers.
class App extends Domain.Model("App", {
  // …
  projections: [RecordChangesWriter],
  streams: [RecordChanges],
}) {}

App.layer(Layer.mergeAll(handlers, RecordChangesWriter.layer, RecordChangesLive));
```

- The feed's entries are `<feed>.Upserted { entity, row, cause? }` and
  `<feed>.Removed { entity, key, cause? }`. `entity` names the entity; `row` is the whole row as
  its row schema encodes it (the browser decodes it with the same schema, so rows stay typed per
  entity); `cause` is the command whose change the entry delivers, when the entity names one.
- `on` is keyed by event tag (or source name) and answers `upserted(row)`, `removed(key)`, an
  array of them, or nothing. The feed keeps no row, so **the event (or a source view's state,
  passed as the handler's second argument) must carry the whole row after it**: events carry the
  outcome.
- `scope(input)` returns the feed (the stream key) the event belongs to, or `undefined` to leave
  it out of every feed. Events without an `on` handler are routed nowhere.
- The aggregate instance a command addresses is the Domain's to say: a command's input names it
  and the aggregate's `keyOf` reads it (alchemy 2.0.0-beta.88). An entity declares no target.
- `cause(event)` names the command whose change an event delivers when that is not the command
  that recorded it, for example a policy that settles a command's write after it persisted, under
  its own command id. The entry carries it (`cause`), and the browser settles that command with
  it. An entity that declares `cause` makes its commands settle only on delivery (or as
  `Unconfirmed` after `settleTimeout`), not when the feed passes the command's own receipt, since
  the change arrives later.
- `Projection` consumes every event an entity maps and routes it to that entity's scope (one
  named route per entity and source), then appends the entity's entries. Its `options` are the
  projection's (`batch`, `version`). Every entity of the projection must be on its feed (a type
  error otherwise). A feed has exactly one writer: list one `Projection` per feed.
- Serve the stream in the Api like any stream (`streams: ["RecordChanges"]`). A model's server
  code imports these from `@lowalch/tanstack-db/server`, which bundles no TanStack DB.

**Delivery.** Like every projection, it runs at least once per input, in order per scope; alchemy
drops a repeated append for the same input. Entries are whole rows (or removed keys), so a
redelivered entry is harmless, and the browser also drops any entry at or before the last `seq`
it applied.

**Hosting cost.** On Cloudflare a feed is **three Durable Object classes, however many entities
it carries**: `<feed>Stream` (the stream), and `<projection>Projection` and
`<projection>ProjectionRun` (the projection's keys and its backfill run). Projections cannot be
`lazy`.

**Backfill.** Every projection replays history: **added to a deployment that already has
history, it first receives every earlier event of its sources** (alchemy's backfill; for a feed
keyed by a scope rather than by its source aggregate, two passes with a global barrier). There is
no "start from now" option. On Cloudflare the deploy that adds it waits for that backfill (see
`DomainCloudflare.layerDurableObjects({ backfillTimeout })`, 30 minutes by default); where no
deploy-time backfill ran, the first Domain call in each isolate starts it. While it runs, live
changes of the feed are routed through the backfill, so the feed reaches the present only once it
completes. Bumping the projection's `version` (or changing the sources it reads) replays it again.

## Declaring (module level)

Declarations are module-level values. They are self-describing: their types come from the
Domain definitions, not from an Api object.

```ts
export const customers = LowAlch.collection(CustomerRows, {
  queries: {
    list: LowAlch.read(Customers).all(),
    page: CustomersByName,
    get: LowAlch.read(Customer).one((row, input) => row.CustomerId === input.CustomerId),
    byProject: LowAlch.read(CustomersByProject).where(
      (row, input) => row.ProjectId === input.ProjectId,
    ),
  },
  commands: {
    create: LowAlch.inserts(CreateCustomer, {
      row: (input, key) => ({ CustomerId: key, Comments: [], ...input }),
    }),
    update: LowAlch.updates(UpdateCustomer),
    remove: LowAlch.deletes(DeleteCustomer),
    addComment: LowAlch.edits(AddCustomerComment, {
      change: (draft, input) => {
        draft.Comments = [...draft.Comments, input.Comment];
      },
    }),
    registerEmail: RegisterCustomerEmail, // bare: no optimistic change
    // `{ CustomerId, IntoId }`: the row is `CustomerId`; the aggregate's `keyOf` reads `IntoId`.
    merge: LowAlch.sends(MergeCustomers),
  },
});

export const summary = LowAlch.query(DashboardSummary); // not an entity: one row, no feed
export const refresh = LowAlch.command(RefreshSomething); // no rows to edit
```

### Entity reads

Use `LowAlch.read(Query)` when the query decides which rows belong. A bare Domain query is
equivalent. By default LowAlch reads a paged answer's `entries`, an array's elements or one
row (none for `null`). For an answer that wraps its rows, such as `{ Items, Count }`, use
`.rows((answer) => answer.Items)`. The selector receives the non-null answer.

| Declaration so far                             | Steps available next                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------- |
| `read(Query)`                                  | `.rows(select)`, `.where(rule)`, `.one(rule)`, `.all()` for an unpaged query |
| `read(Query).rows(select)`                     | `.where(rule)`, `.one(rule)`, `.all()` for an unpaged query                  |
| After `.where(rule)`, `.one(rule)` or `.all()` | None                                                                         |
| A bare `Query`                                 | Use `read(Query)` to add steps                                               |

- `.where(rule)` uses a boolean `(row, input)` rule to decide membership in a list. After
  `.rows(select)`, the rule's row type comes from the selector. The feed gives a rule the
  entity's own rows, so a rule may read only what those rows have: selecting rows with extra
  fields and reading them in a rule is a type error on that declaration.
- `.one(rule)` uses the same kind of rule for a single row. Read it with `.findOne()` to render
  the `Missing` state.
- `.all()` includes every row in the client's scope. For a paged query the method is absent
  from the type, and calling it from JavaScript throws at declaration time.

```ts
const byProject = LowAlch.read(WrappedCustomersByProject)
  .rows((answer) => answer.Items)
  .where((row, input) => row.ProjectId === input.ProjectId);
```

Each `collection` query must return the entity's row type after selection. A paged query's
accessor takes its page as the second argument, for example
`customers.search(input, { after, take })`. Declare a Domain query with one membership rule
and row selector per `Rows` entity. Repeating the same declaration is allowed. A conflicting
declaration throws a LowAlch error naming the query and entity.

**Rows the feed cannot place: `.follows(view, key)`.** An entity's feed carries each row to its
scope (an account, an owner). Rows a reader sees for another reason (a task shared with them,
one visible to everyone) are not on their feed, and must not be: who may read a row is the query
handler's decision, made with the caller's session. A read can instead follow any view or stream
the Api serves, and ask its query again whenever that changes at the key an input names:

```ts
export const tasks = LowAlch.collection(TaskRows, {
  queries: {
    visible: LowAlch.read(VisibleTasks)
      .follows(SharedTasks, (input) => input.email) // ids of tasks shared with this address
      .follows(EveryoneTasks, () => "everyone"), // ids of tasks everyone may see
  },
});
```

- The followed read only says **when** to ask. The query's answer replaces the subset in one
  step, so a row the reader lost is gone and one they gained is there. Nothing the reader may not
  see is sent to them; a followed view can hold ids only.
- The rule lives in one place, the query's handler (`tasks.filter((task) => canRead(task, who))`),
  and the followed view's own Layer guards its read, as for any view.
- The subset connects to what it follows before its first ask, so an answer is never older than
  its baseline. A change while disconnected is noticed on reconnect. A transport failure is
  retried on the client's `retry`; a failure for good is reported on the collection, and its rows
  stay.
- Rows are the entity's rows, so the entity's commands and their optimistic edits work on them. A
  command the reader may not send is rejected by the aggregate's `decide`, typed, and rolls back.
- It costs one more ask per change at the followed key, debounced by `reloadDelay`. Follow a key
  as narrow as the audience (an address, a team), not one every reader shares, where you can.
- A client with `live: false` follows nothing.

`fixtures/tasks.ts` is the whole pattern: an owner's feed, two id-only views, one query, one
`canRead`.

**Which row a command addresses, and which aggregate.** A call passes only the command's input.
The aggregate instance it addresses is in that input: the aggregate's `keyOf` reads it, on the
server and in LowAlch's local prediction alike. The row its optimistic edit changes is the input's
field named like the row key (`CustomerId` above), or the command's `key: (input) => string`
option. A command of an entity whose input has neither is a **compile error** at the `collection`
declaration (`updates`, `deletes`, `edits`, `sends` and bare commands).

| Declaration                                | What it does                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| `inserts(Cmd, { row, key? })`              | a create: `row(input, key)` is the pending row (checked as a row)      |
| `updates(Cmd, { key?, fields?, input? }?)` | the input's fields that are row fields replace the row's (not the key) |
| `deletes(Cmd, { key? }?)`                  | the row leaves every subset                                            |
| `edits(Cmd, { change, key? })`             | `change(draft, input)` edits a writable draft typed from the row       |
| `sends(Cmd, { key? }?)` or a bare `Cmd`    | no optimistic change; the command settles through the feed             |
| `LowAlch.command(Cmd)`                     | not an entity: no row key                                              |

**Nested inputs.** When a command's input holds the row fields under another field
(`{ value: { CustomerId, … } }`), `updates` declares `fields: (input) => input.value` (the fields a
call sets) and, for `paced`, `input: (row) => ({ value: row })` (the input sent for a merged row);
`key: (input) => input.value.CustomerId` names the row.

**Confirmed by the reply.** A command whose reply carries its events settles at the reply
instead of the feed. Declare the reply with `LowAlch.Events(...)`, listing the command's events,
and answer it with `LowAlch.replied` in the aggregate:

```ts
export class RenameCustomer extends Domain.Command("RenameCustomer", {
  input: { CustomerId: Schema.String, Name: Schema.String },
  events: [CustomerRenamed],
  reply: LowAlch.Events(CustomerRenamed),
}) {}

// in the aggregate
reply: { RenameCustomer: LowAlch.replied },
```

Nothing changes in the declarations. When the reply arrives, every entity on the command's feed
that maps the aggregate's events runs its `on` handlers over them, as the feed's projection will,
and its loaded subsets show the changes at once: upserts and removals, in this client's scope.
The changed rows are held there: answers show them, and feed entries of other commands for those
rows are dropped, until the feed delivers this command. A hold that `settleTimeout` ends after it
dropped an entry reloads its subset. Use it when the feed lags behind the aggregate, such as a
feed published after slower projections. An entity that declares `cause` (its changes arrive
later, under another command) still waits for the feed, and so does a call whose own entity
declares it or does not map the command's aggregate directly (a view-sourced entity, say). An
entity whose entry of the command arrived before the reply keeps what the feed showed.

**Creates.** The pending row needs its key before the server answers, so `inserts` chooses it on
the client: `key(input)` when declared (a key the caller can predict from the input), else the
input's field named like the row key when the call passes it, otherwise a fresh
`crypto.randomUUID()`. A call may leave that field out (its type makes it optional): the input is
sent with the chosen key in it, so the aggregate's `keyOf` addresses the new instance by it, the
server's row has the same key and the pending row is replaced in place.

## Reads: stock `useLiveQuery`

`customers.list(input)` is a TanStack DB collection descriptor. Use it directly as a source:

```tsx
const res = useLiveQuery((q) =>
  q.from({ customer: customers.list({ account }) }).orderBy(({ customer }) => customer.Name),
);

return LowAlch.match(res).on({
  [LowAlch.anyOf("Loading", "Retrying")]: () => <Skeleton />,
  Ready: ({ data, feed }) => <List rows={data} stale={Option.isSome(feed)} />,
  NotMember: (error, { retry }) => <NoAccess onRetry={retry} />,
  RpcClientError: (_error, { retry }) => <Offline onRetry={retry} />,
});
```

There is no hook of ours: joins, `where`, `orderBy`, `limit`, `findOne` and `select` are
TanStack DB's. The descriptor is materialised by the provider's `DbClient`, so the same
module-level declaration serves every account.

### States

`match(res)` reads a stock live query result once and gives one of:

| State                                     | When                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `Loading`                                 | the first load runs; nothing to show                                                                                |
| `Retrying { error, attempt, data }`       | the data was ready and a source lost its feed; it is retrying after `error` (`health.failureReason`; first retry 2) |
| `Ready { data, feed, retry }`             | the data is current; `feed` is `Some(error)` when a source's live updates stopped for good                          |
| `Missing`                                 | a single-result query (`.findOne()`) is ready and found no row                                                      |
| `Disabled`                                | the query function returned no query (only when it can)                                                             |
| each tagged error, as the original object | the first load failed (the original instance from `res.health`; there is no `res.error`)                            |

Every handler also receives `{ retry }` as its second argument; `Ready` carries it too. `retry`
calls `res.collection.reload()`, which reloads failed sources: a failed live query does not
recover by itself when its source does. Untagged failures (bugs, undecodable data, a server
defect) are defects: `match` throws them to the error boundary. `Retrying` also carries `data`
(an addition to the approved shape: after first readiness there is always data to keep showing).

Without `orElse`, name every live state and Domain error. Unknown and duplicate tags are type
errors. Use `anyOf(...)` to share a handler across tags.

### Suspense

`LowAlch.Suspend` is a `Loading` handler that suspends to the nearest `<Suspense>` instead of
rendering a placeholder. Everything else stays a branch: a typed rejection of the first load
renders its own handler (it never reaches an error boundary), `Retrying`, `Ready` and `Missing`
are unchanged, and a defect still throws to the error boundary.

```tsx
const res = useLiveQuery((q) => q.from({ note: notes.list({ account }) }));

return LowAlch.match(res).on({
  Loading: LowAlch.Suspend,
  QueryRefused: () => <Refused />,
  RpcClientError: (_error, { retry }) => <Offline onRetry={retry} />,
  Retrying: ({ data }) => <NoteList notes={data} reconnecting />,
  Ready: ({ data }) => <NoteList notes={data} />,
});
```

It is still the stock `useLiveQuery`. A suspended render never commits, so its subscription
never starts: `Suspend` observes the result's collection itself until the first load ends (ready,
a typed rejection, a crash or a cleanup) and throws one promise, shared by every render waiting
on the same source collections of the same client (another client's read of the same
declaration waits on its own load), that resolves then and never rejects. The retried render builds a new live
query over the loaded sources and is `Ready` (or the error) at once: a first mount renders twice
suspended (React pre-renders a suspended tree once more) and once with the data. `Suspend` is a
type error on any key but `Loading`.

- **Input change.** A reader that was ready and suspends on a new input (a subset not loaded
  yet) replaces its content with the fallback, as any suspending update does. Make the change in
  `startTransition`, or read the input through `useDeferredValue`, to keep the old list on
  screen until the new one is loaded.
- **React's reveal throttle.** Once React shows a fallback it keeps it about 300 ms before it
  reveals the content, however soon the data arrives.
- **Observer lifetime.** After the load ends, `Suspend` keeps observing the collection until a
  committed reader subscribes, or for 5 s (TanStack DB's suspense `gcTime`), so a retry that
  reuses it finds it loaded; an unmounted or discarded render's collection is released then.

### Errors without plumbing

Each subset's row type carries a type-only marker, `Row & { readonly [Errors]?: E }` (a unique
symbol no row holds). `E` is computed from the definitions: `Api.QueryError<Query>` (rejections,
middleware errors, `ConsistencyTimeout` for `waitsFor`, `RpcClientError`) and
`Api.ReadError<Feed["definition"]>` (the entity's feed: its rejections, middleware errors and
`RpcClientError`). `match` recovers the union from the result's
`data` type through `from`, `where`, `orderBy`, `limit`, joins, `findOne`, whole-row selects and
spread selects (`{ ...customer, extra }`).

A field projection (`select(({ c }) => ({ id: c.CustomerId }))`) drops the marker. For that
case the app declares a floor once, by module augmentation:

```ts
declare module "@lowalch/tanstack-db" {
  interface Register {
    readonly errors: LowAlch.ApiErrors<typeof AppApi>; // every read error of the Api
  }
}
```

Without a registered floor, a projection's errors are any tagged failure, so `match` then needs
`orElse`.

## Writes: TanStack DB transactions

A command is a callable that returns TanStack DB's own `Transaction`:

```ts
const tx = customers.update(
  { CustomerId: id, Name },
  {
    onCommitted: (settled) => toast.saved(),
    onRejected: { NotFound: () => toast.gone(), orElse: (error) => toast.failed(error) },
  },
);

await tx.when("settled"); // rejects with the original tagged rejection

customers.addComment({ CustomerId: id, Comment });
```

- A call takes the command's input only, which names the aggregate instance it addresses; a
  `target` at a call site is a type error. The package sends plain, serialisable data: the input,
  with `consistency: "eventual"` (it settles through the feed instead). The transaction's id is the
  Domain `commandId` (pass `id` to choose it), so a resend with the same id is idempotent.
- A call needs a client: with none registered it throws before anything is sent.
- It applies the optimistic change (`inserts`/`updates`/`deletes`/`edits`) to every
  materialised subset of the entity that shows the row (an insert goes where the subset's rule
  holds, or to subsets without a rule), sends the command, and **settles when the feed has
  delivered the change** caused by that command id: the waiter resolves right after the feed's
  sync `commit()`, so the optimistic value is replaced by the committed one in the same step
  (never back to the old one). A command whose change the feed does not carry (a no-op, or an
  event `on` ignores) settles once the feed passed the stream's cursor after the command
  (the latest entry's `seq` from `stream.peek(scope, { atLeast: receipt })`). A command with no
  row feed settles when it returns.
- A typed rejection rolls back and reaches `onRejected`, `when("settled")`, `effect` and
  `result` as the original instance. `onRejected` takes one handler per tag or `anyOf(...)` key,
  with `orElse` required unless every error is listed; it is checked against
  `Api.CommandClient`'s errors for that command, less two LowAlch rules out: `ConsistencyTimeout`
  (it never asks for `"strong"`) and `CommandIdReused` (each call has its own id). Either one
  reaching a call is a bug, so it fails as a `LowAlch.Defect`.
- A command that replies with `LowAlch.Events` settles `Committed` at the reply, with its
  changes shown in every entity on its feed.
- If the feed does not deliver within the client's `settleTimeout`, the command settles as
  `Unconfirmed` (the server accepted it) and the entity's subsets reload; it never hangs.
- `Committed` means the loaded subsets hold the change. When no feed can deliver it (a client
  with `live: false`, a feed that failed for good), the command settles `Unconfirmed` at the
  server's reply and the entity's loaded subsets reload, so an app never re-reads to be sure.
  With no subset of the entity loaded, nothing shown can be stale and it settles `Committed`.
- With `settle: "commit"` (a client setting), a call settles `Committed` at the server's reply:
  Domain committed it, so it is saved, though its read models may still be catching up. The rows
  its optimistic edit left (a create's row also when no loaded subset took it) stay shown as
  saved rows (`$hasPendingWrites: false`) in the loaded subsets of its entity, in subsets that
  load later (a page opened on a created row), and in place of a rule-placed subset's first
  answer when that fails before its read model holds the row. They stay until the feed confirms
  the call (it delivers its change or passes the stream's cursor after it) or `settleTimeout`
  passes; a subset still holding one then asks its query again. A created row stays over answers
  that leave it out until one holds it, or six settle timeouts passed. Use it when an entity's
  rows come from read models that lag the command (a projection into SQL): the UI moves on at the
  commit and the read models catch up behind it. A rejected call rolls back as before. A client
  that does not follow its feeds (`live: false`) settles as `"feed"` does. So does a create under
  a provisional key, one its input does not carry in its key field (the server names the row, as
  an owner system assigning an id does): the client cannot know the row's identity at the commit,
  so the feed's row replaces the pending one.
- `command.with({ client?, onCommitted?, onRejected? })` binds a client and default reactions.
- `command.effect(input)`: an `Effect<Settled, E>` with the typed error channel (state machines,
  tests). `command.result(input)` is a promise of `Committed | Unconfirmed | E` for `match`, to
  await where there is no Effect: a React transition, a form's submit. It never rejects for a
  typed error; a defect rejects, as does a call on a closing or closed client. The optimistic
  edit is applied before it returns. Both forms use a bound client or the mounted provider;
  `effect` also reads the `LowAlch.Client` service. A sent transaction settles even if its
  caller stops waiting.
- `command.receipt(input)` is a promise of `Receipt | E`, resolved at the server's reply: the
  command committed, and the feed has yet to confirm it. Await it to move on at once, such as
  opening the row a create made (`LowAlch.created` names its key before the reply), while the call
  keeps settling as `result` does. A `Receipt` carries the reply and the command's `stream` and
  `version`. Until the call settles, its optimistic edit also shows on subsets of its entity that
  load meanwhile (a page opened on the created row), and stays there until their next answer once
  it settled, or the settle timeout: a read model that lags the feed answers without it until it
  catches up. A queued (offline) call resolves its receipt when it settles.
- `LowAlch.receipt(transaction)` is the same receipt for a direct call (one that passes `id`, say):
  it resolves at the reply and rejects with the original rejection, as `when("settled")` does.
- `command.options`: `{ onMutate, mutationFn }` for `createOptimisticAction`. A call that edits
  no loaded row runs the command beside the (empty) transaction, which TanStack completes at once.
  `onMutate` resolves the call (a create's key is chosen there) and `mutationFn` sends that same
  key.
- `updates` commands also have `command.paced`: `{ onMutate, mutationFn }` for
  `usePacedMutations` (add a `strategy`). Each call resolves its row key as a direct call does;
  the merged transaction sends one command per edited row, with its
  input read from the row's key and the fields the merged calls changed (so the input fields
  must be row fields; `input(row)` receives that partial row), under the id
  `<transaction id>:<row key>` (paced transactions cannot take a caller id).

### Deciding a command before it is sent

Opt in on the entity with `state`, and a command is decided on the client first with the
aggregate's own `decide` and `evolve` (alchemy's `Aggregate.predict`):

```ts
class TaskRows extends LowAlch.Rows("TaskRows", {
  feed: OwnerTaskChanges,
  row: Task,
  key: "TaskId",
  from: [TaskAggregate],
  on: { TaskChanged: (event) => LowAlch.upserted(event.task) /* … */ },
  state: (task) => ({ task }), // the aggregate's state, from a row
}) {}

const db = LowAlch.make({ api, layer, scope, context: Context.make(Who, me) });
```

| `decide` answers                              | The call                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| a rejection                                   | is refused at once with that typed rejection: no optimistic edit, nothing sent                   |
| events                                        | shows the rows its events give through the entity's own `on`, then is sent and settles as always |
| nothing the client can know (`Unpredictable`) | behaves as without `state`: the declaration's edit, and the server decides                       |

- The rule is written once, in `decide`. The server still judges every command, so the local
  answer is only early; a stale or forged client changes nothing.
- `context` is what the commands' middleware provides (a session), as a client-side
  `Context`. Without it a command that reads one is `Unpredictable`.
- `state` is available when `from` holds exactly one aggregate. The state is built from the
  loaded row with the call's key; a create starts from the aggregate's `initial`; a command whose
  row is not loaded is not decided here. `decide` sees `version: 0`.
- The declaration's `row`, `change` and field copying remain the edit whenever nothing is
  decided here, and for a call restored from the offline queue after a reload.
- `createOptimisticAction` (`command.options`) and paced calls are not decided here.

### The created key

An `inserts` call returns a `LowAlch.Created` transaction: its `metadata` holds the new row's key
under `LowAlch.createdKey`, set before the call returns. Read it with `LowAlch.created`, for
example to navigate to the new record without awaiting the server:

```ts
const tx = customers.create({ Name, Email });

navigate({ to: "/customers/$id", params: { id: LowAlch.created(tx) } });
```

`created` only accepts an `inserts` transaction (a type error otherwise). Every entity call's
transaction carries the addressed row's key under the same `metadata` key, including those made
by `createOptimisticAction(command.options)`.

Module-level commands cannot read React context: the `Provider` registers its client while it is
mounted. A command called with no registered client (during server rendering, outside the
provider) or with two different clients mounted throws; pass one with `command.with({ client })`.

Pending UI comes from TanStack DB: rows carry `$hasPendingWrites`. An action with no row to show
uses React's `useTransition` around `await command(input).when("settled")`.

Commands are designed so `@tanstack/offline-transactions` can be adopted later (idempotent on the
id, serialisable call); it is not integrated.

## Configuration

```tsx
import { Provider } from "@lowalch/tanstack-db/react";

const db = LowAlch.make({
  api: AppApi,
  layer: AppApi.layerClientWebSocket(url).pipe(Layer.provide(clients)), // or `runtime: ...`
  scope: accountKey, // the scope (stream key) every feed reads
  retry: LowAlch.transient, // optional; transport failures 3×, nothing else
  settleTimeout: 10_000, // optional
  settle: "feed", // optional; "commit" settles calls at the server's reply
});

<Provider client={db}>{children}</Provider>;
```

`make` returns a TanStack `DbClient` holding the Domain connection as a dependency
(`client.requireDependency(...)`); `Provider` renders TanStack's `DbProvider` with it. Give the
client a `layer` (the connection builds and, on `LowAlch.close(db)`, disposes it) or a
`runtime` that already holds the Api client. Queries, commands, and stream `peek` and
`events` run in that runtime's Effect context. The `clock` setting overrides its Clock
for endpoint calls and supplies the clock for LowAlch's own waits.

Run `yield* LowAlch.close(db)` in an Effect or
`await Effect.runPromise(LowAlch.close(db))` at a JavaScript boundary. When close begins,
new commands and paced transactions still waiting for their strategy fail immediately with
`LowAlch client is closing or closed`. Pending optimistic edits roll back. A read that
starts syncing during or after close is a bug in the caller: its collection fails immediately
with a `LowAlch.Defect` whose cause says the client is closing or closed, which `match` throws
to the error boundary, and it registers no subset or feed. A subscriber that throws while its
transaction rolls back does not stop the shutdown; its error is logged. Every caller of `close`
waits for the same shutdown, so do not await `close` from inside a collection's own cleanup: it
would wait for itself.

Close keeps the collections and feeds available while admitted commands settle. A server
rejection rolls back with the original error. A reply received before the deadline gets the
full feed confirmation timeout and settles as `Committed` or `Unconfirmed`. A reply still
outstanding `settleTimeout` milliseconds after close began fails with
`LowAlch client closed before the server replied` and rolls back. LowAlch requests
interruption and ignores any later reply. Close waits for collection cleanup and feed
finalizers, then disposes the runtime it built. Concurrent and repeated calls share one
close operation. The caller owns a supplied runtime.

Use `LowAlch.layer(config)` to give an Effect application a client scoped to its layer.
It provides the TanStack client as `LowAlch.Client` and closes it when the scope exits,
including failure and interruption. LowAlch's own waits use the ambient Clock by default
in a scoped layer.
Pass the layer to `Atom.runtime` or compose it with your application's layers.

```ts
const customersLayer = LowAlch.layer({
  api: AppApi,
  layer: AppApi.layerClientWebSocket(url).pipe(Layer.provide(clients)),
  scope: accountKey,
});

const refresh = Effect.gen(function* () {
  const db = yield* LowAlch.Client;
  LowAlch.reload(db, CustomerRows);
}).pipe(Effect.provide(customersLayer));
```

`LowAlch.reload(db, Rows)` reloads every loaded subset of an entity in one client (one snapshot
transaction each, no flicker; calls within `reloadDelay` reload once). Use it for a change the
feed does not carry: a write through another path than the entity's commands, while that path
exists. A client with `live: false` loads subsets on observation, on explicit reload and after
its own commands (which settle `Unconfirmed`). It opens no feed. For server rendering, make one such client
per request, call `dehydrate()` on it, then `hydrate(state)` on the browser's client. The
collection ids match because both clients derive them from the declaration, query and input.

`retry` is an Effect `Schedule`. The default, `LowAlch.transient`, retries transport failures
after 250, 500 and 1,000 ms. Use `Schedule.while` to select which typed failures to retry.
Before a subset first becomes ready, exhausting the schedule fails the load. After readiness,
a retry reports `failureReason` (`Retrying`), and a stopped retry keeps the rows (`Ready.feed`).
A new reload request during retry backoff can re-ask after its debounce.

Retries, reload debounces and command settlement use Effect's `Clock`. The scoped layer
uses the ambient clock. Pass `clock` in the config to provide a clock directly to `make` or
override the layer's clock.

## Offline: `@lowalch/tanstack-db/offline`

Opt in on the client. Left out, nothing changes: a call is sent at once and fails with the
transport.

```ts
import * as LowAlch from "@lowalch/tanstack-db";
import { offline, status } from "@lowalch/tanstack-db/offline";

const db = LowAlch.make({ api, layer, scope: accountId, offline: offline() });

const tx = notes.rename({ NoteId, title }); // the same call, the same transaction
await tx.when("settled"); // queued while the network is away; the row shows `$hasPendingWrites`

const { data } = useLiveQuery((q) => q.from({ status })); // [{ online, queued, leader, durable }]
```

It is built on TanStack DB's `@tanstack/offline-transactions` (an optional peer, `1.2.0`): its
executor stores, orders, retries and replays the calls and elects the tab that sends. LowAlch
writes no outbox of its own.

- **A call is stored as data** before it is sent: the declaration's name, the row key, the input
  encoded by the command's schema (it names the aggregate instance), and the `commandId`. The
  queue is a local collection of the client, `calls`, readable like any other; a row leaves when
  its call settled.
- **Replay after a reload.** The next client of the same scope restores the queue and sends each
  call again with the same `commandId`, in the order called. A restored call's optimistic edit
  shows again on every subset that loads, with the key it was given (a create is the same row),
  until it settles.
- **Failures.** A typed Domain rejection is permanent: the optimistic edit rolls back and
  `when("settled")`, `effect` and `result` get the original instance. A transport failure
  (`RpcClientError`) is retried under the executor's backoff, and at once when the browser says it
  is back online. Any other failure is a defect and permanent. A call rejected while replayed
  after a reload has no transaction left to reject, so it is kept as a row of `rejected` with its
  error; delete the row to dismiss it.
- **Status** is one row of the `status` collection: `online` (the detector says so and the last
  send reached the server), `queued` (calls stored or being sent by this tab), `leader` and
  `durable` (calls survive a reload: storage works and this tab leads). It is data for
  `useLiveQuery`, machines and stories; there is no hook.
- **Scopes.** Storage and leadership are named by the client's `scope`
  (`lowalch-offline:<scope>`), so two accounts never share a queue.
- **Options.** `offline({ storage?, leaderElection?, onlineDetector? })` takes the library's
  interfaces. The defaults are the library's: IndexedDB, else localStorage; Web Locks, else a
  BroadcastChannel; the browser's online detector. With no storage, calls are sent at once and
  `durable` is `false`.
- **Lazy declarations.** A stored call whose declaration is not loaded yet (a lazy route) waits
  and is retried; it is never dropped.

**Several tabs.** One tab leads and sends the queue; when it closes, another takes over and
sends what is stored, so nothing is lost. The library has no way for another tab to hand a call
to the leader: a tab that does not lead sends its own calls at once, and they are not stored
(`leader: false`, `durable: false`). That is safe, as a `commandId` is idempotent, but such a call
fails with the transport while offline. With Web Locks a tab leads until it closes.

**What LowAlch adds to the library, and why.** Its `collections` are fixed when the executor
starts, and a transaction with no mutation is never stored, while LowAlch's optimistic edits land
on subset collections that are made as they are observed, and some calls edit no loaded row. So
the executor's only collection is `calls`: every call is one inserted row there, and LowAlch
applies the command's own edit to the subsets, holding it until the executor settles the call.

## The subset model and its trade-offs

An account can have too many rows to load a whole entity, so there is **one collection per
(query, input)**, a subset, created through a module-level descriptor that each `DbClient`
materialises. All subsets of all entities on one feed in one client listen to the **same**
subscription of that feed's stream for the client's scope: one subscription per feed per client,
started with the first subset of any of its entities and released with the last. It hands each
subset the entries of its own entity (an entry of an entity no subset reads passes by).

The subscription deduplicates entries by sequence and resumes from its last sequence after a
failure.

The declaration determines who places rows after a feed change:

- With `.where(rule)`, `.one(rule)` or `.all()`, the rule decides. An upsert inserts or updates a row when the rule
  holds and removes it when the rule stops holding. A removal deletes the row where present.
  `.all()` always includes the row. A load reads the feed cursor before sending the query and
  applies entries buffered after that cursor over the answer. These declarations only re-ask
  on explicit reload, so the rule must agree with the server query.
- Without a rule, the query decides. Every delivered entry patches the rows in place once
  regardless of the last query's cursor and requests a re-ask, including changes outside a page.

Query-decided subsets retain entries since the last clean answer and replay them over the next
answer. A removal deletes its key. An upsert replaces a row in the answer or keeps an omitted row
that the subset already shows, including a confirmed optimistic insert. The first load writes
with replay. A ready subset discards up to two consecutive answers overtaken by the feed, then
writes the next with replay so that other rows can refresh under continuous changes.

An answer is clean when replay leaves it unchanged and no entries arrived in flight. When replay
changes the answer, the subset can make up to three corrections with increasing delays. If the
third correction still disagrees, the query answer wins and the subset clears the retained entries.
A new feed entry resets the correction count. An explicit reload clears the count and starts with
the query answer, with entries received in flight handled by the same replay and discard rules.

While corrections run, a row the server has moved out of the subset stays visible, so a page can
briefly hold more rows than its limit. With the default `reloadDelay` of 50 ms the corrections
wait 100, 200 and 400 ms, about 750 ms in all plus the time each query takes, and further feed
entries extend it.

This client's own writes outlast a read model that lags the feed. Once the feed delivers a change of
a command this client sent, every subset that shows the row keeps the change over its answers,
explicit reloads included, until an answer holds the same row or omits a removed one. Then the
answer shows again. A rule-decided subset keeps the change even if an answer leaves the row out. A
query-decided subset keeps it only while the answer still shows an older version of the row. If the
answer leaves the row out, that answer wins once the corrections end, since the row may have moved
out of the subset. The change is kept for at most six settle timeouts, after which the subset asks
again. Other clients' changes follow the correction rules above.

A query that declares `waitsFor` reads this client's writes, as Alchemy's Effect UI adapter does.
The client keeps the commits of its commands from the last six settle timeouts, the newest per
stream and at most 32 streams, and passes them as `atLeast` whenever a subset that already shows an
answer asks such a query. A subset's first answer does not wait, so a list or record opened right
after a write shows at once, with the client's kept and held rows over it. If the client has recent
writes, a waiting ask follows. The
server then answers only after those read models have applied the writes, so a lagging read model
cannot return this client's rows stale. If they do not catch up in time (`ConsistencyTimeout`), the
subset reports no error: its rows and holds stay, and it asks again after a settle timeout or at its
next request. The server checks every passed commit against every `waitsFor` read, so each ask after
a write waits as long as the slowest projection, and its cost grows with the client's recent writes.

These writes live in memory, so a reload forgets them: the reloaded page can answer from a lagging
read model without the rows it just created, and nothing asks again. With `recent`
(`LowAlch.make({ ..., recent: sessionStorage })`) the client keeps them for the same six settle
timeouts, per scope and tab. After a reload its queries still wait for those commits, the feed's
entries of its commands stay its own, and the rows its creates left (with its later edits of them)
show, as a committed create does, in subsets whose query waits (`waitsFor`). A restored row never
covers a row an answer already holds, so another client's later edit wins, and the first answer
that waited for this client's writes ends it either way: a row that answer leaves out was deleted
or moved out, by this client or another. Subsets whose query does not wait cannot tell that from a
lagging read model, so they show no restored rows. Rows are stored as their row schema encodes them; a row the schema no longer reads is dropped.

`reloadDelay` coalesces feed changes and explicit reloads into one request. Each subset can have
one query in flight and one waiting. A debounced feed change or explicit reload can preempt a
retry backoff. A ready subset writes each accepted answer in one snapshot transaction and
keeps its readiness. With `live: false`, the same debounce coalesces explicit reloads.

A read model that lags the feed longer than the corrections wait can still return stale rows.
A new row omitted by a lagging answer appears at the next change or reload. Domain's `waitsFor`
needs an `atLeast` receipt with the originating aggregate stream and version. The feed delivers
row changes with the feed's own cursor.

Each loaded cursor page re-asks with its own `after` and `take`. A change that shifts a boundary
can leave adjacent pages overlapping or with a gap until those pages are loaded again.

Creates use client-chosen keys. If the server uses another key, the row appears
through the rule or the reload.

## XState: `@lowalch/tanstack-db/xstate`

A machine invokes a command through `invoke(command)` from
`@lowalch/tanstack-db/xstate` (production code imports it there, never from a testing entry;
`story/xstate` re-exports it), registered as an actor and run with `@xstate/effect`'s
`createEffectActor`:

```ts
const editor = setupEffect({ actors: { rename: invoke(notes.rename) }, schemas }).createMachine({
  states: {
    Saving: {
      invoke: {
        src: "rename",
        input: ({ context }) => ({ NoteId: context.NoteId, title: context.draft }),
        onDone: () => ({ target: "Saved" }),
        onError: ({ event }) => ({
          target: isTagged(rejection(event.error), "NoteMissing") ? "Stale" : "Failed",
        }),
      },
    },
  },
});
```

It is `createEffectLogic` over `command.effect(input)`: the invoked actor's output is the
`Settled` value. Its error reaches `onError` as `@xstate/effect`'s `EffectFailure` around the
Effect's cause; `rejection(event.error)` (from `@lowalch/tanstack-db/xstate`) answers the typed rejection
inside, the original instance. The logic is marked with its command,
which is what makes "the command it asked for" observable: XState 6's pure `transition` returns,
for each invoked actor, an `@xstate.spawn` executable action holding the actor `logic`, its `id`
and resolved `input`; the story reads the mark from `logic`, and names the command by the key it
is registered under in `setup({ actors })`. Plain XState logic works the same once marked:
`mark(createAsyncLogic({ run: ({ input }) => command.result(input) }), command)`. In production
the invoked command runs on the client the `Provider` registered; for a running machine in a story
the `Runner` service the story provides runs it on the story's client.

## Publishing declarations

A package that emits `.d.ts` files can export a `Rows` entity with its inferred type: the types
an entity's `writer` names (`Writer`, `WriterInput`, `WriterPayload`) are exported from the root
and from `./server`. `fixtures/declarations.ts` is compiled with `declaration: true` in the
typecheck, and fails with TS4020/TS4023 without them.

## Seams for test kits: `@lowalch/tanstack-db/internal`

`@highalch/story` needs a few behaviour-preserving seams of the core, published as
`@lowalch/tanstack-db/internal` and **not covered by semver**. The story clock reads `waitKind` to
distinguish retries, reload debounces and settle timeouts. The test kit also uses `connectionOf` and
`Connection` (a client's feeds, each with a read-only `current`: caught up and not failed, and its
materialised subsets), the constructors of `match`'s live states (`Live`, `fromLive`) and of
`Settled`, and `keyOf`. Applications import `@lowalch/tanstack-db`.

## Deliberately not done

- On-demand loading (`syncMode: "on-demand"`, `loadSubset`): subsets are whole query answers.
- Offline: no persistence or queueing of transactions (the design leaves room for
  `@tanstack/offline-transactions`).
- Accumulating pages (infinite lists): each page is its own subset.
- Live refresh of `LowAlch.query` results: they have no feed; `retry` (or a remount after GC)
  reloads them.
- A command never edits a `LowAlch.query` row.
