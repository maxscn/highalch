import * as Domain from "@alchemy.run/domain";
import type { DecideContext } from "@alchemy.run/domain/Aggregate";
import type * as Model from "@alchemy.run/domain/Model";
import { Context, Deferred, Effect, Layer, ManagedRuntime, Option, Schema } from "effect";
import { RpcMiddleware } from "effect/rpc";
import * as LowAlch from "@lowalch/tanstack-db";

/**
 * A Domain whose writes settle later, as writes through a policy do: a command records a decision
 * (`EntryRecorded`, before anything is stored), a policy persists it to the store and settles the
 * entry under its own command id (`settle:<command id>`). Only the settled fact reaches the row
 * feed, with the original command as its `cause`. Command inputs nest the row fields in `value`
 * (its `EntryId` names the instance), and the list query wraps its rows in `{ Items, Count }`. An
 * entry's account is given when it is first saved, and kept by the aggregate. The feed is guarded: a reader (the
 * `ReadSession` middleware provides who) reads only its own account's feed.
 */
export const Entry = Schema.Struct({
  EntryId: Schema.String,
  account: Schema.String,
  text: Schema.String,
});

export type Entry = typeof Entry.Type;

export class EntryRecorded extends Domain.Event("EntryRecorded", {
  requestId: Schema.String,
  entry: Entry,
  remove: Schema.Boolean,
}) {}

const Settlement = {
  requestId: Schema.String,
  entry: Entry,
  remove: Schema.Boolean,
  stored: Schema.Boolean,
};

export class EntrySettled extends Domain.Event("EntrySettled", Settlement) {}

export class EntryEmpty extends Domain.Rejection("EntryEmpty") {}

export class SaveEntry extends Domain.Command("SaveEntry", {
  input: {
    value: Schema.Struct({ EntryId: Schema.String, text: Schema.String }),
    /** The account of a new entry; an existing entry keeps its own. */
    account: Schema.optionalKey(Schema.String),
  },
  events: [EntryRecorded],
  rejects: [EntryEmpty],
}) {}

export class DropEntry extends Domain.Command("DropEntry", {
  input: { value: Schema.Struct({ EntryId: Schema.String }) },
  events: [EntryRecorded],
}) {}

export class SettleEntry extends Domain.Command("SettleEntry", {
  input: Settlement,
  events: [EntrySettled],
}) {}

const State = Schema.Struct({ text: Schema.NullOr(Schema.String), account: Schema.String });

const recorded = (
  state: typeof State.Type,
  context: DecideContext<string>,
  text: string,
  remove: boolean,
) => [
  new EntryRecorded({
    requestId: context.commandId,
    entry: { EntryId: context.id, account: state.account, text },
    remove,
  }),
];

export class Ledger extends Domain.Aggregate("Ledger", {
  id: Schema.String,
  state: State,
  initial: { text: null, account: "" },
  commands: [SaveEntry, DropEntry, SettleEntry],
  keyOf: (command) => {
    if (command._tag === "SettleEntry") return command.entry.EntryId;

    return command.value.EntryId;
  },
  decide: {
    SaveEntry: (state, command, context) =>
      Option.match(
        Option.liftPredicate(command.value.text, (text) => text.length > 0),
        {
          onNone: () => new EntryEmpty(),
          onSome: (text) =>
            recorded({ ...state, account: command.account ?? state.account }, context, text, false),
        },
      ),
    DropEntry: (state, _command, context) => recorded(state, context, state.text ?? "", true),
    SettleEntry: (_state, command) => [
      new EntrySettled({
        requestId: command.requestId,
        entry: command.entry,
        remove: command.remove,
        stored: command.stored,
      }),
    ],
  },
  evolve: {
    EntryRecorded: (_state, event) => ({ text: event.entry.text, account: event.entry.account }),
    EntrySettled: (state) => state,
  },
}) {}

/** Who reads: the account the `ReadSession` middleware found for the request. */
export class Reader extends Context.Service<Reader, { readonly account: string }>()(
  "Test/Reader",
) {}

export class ReadSession extends RpcMiddleware.Service<ReadSession, { provides: Reader }>()(
  "Test/ReadSession",
  {},
) {}

/** The session of a reader of `account`, as an in-process client's server side runs it. */
export const session = (account: string) =>
  Layer.succeed(ReadSession, (effect) => Effect.provideService(effect, Reader, { account }));

export class NotYours extends Domain.Rejection("NotYours") {}

/** The guarded feed: one stream per account, readable by that account only. */
export class LedgerChanges extends LowAlch.Feed("LedgerChanges", {
  scope: Schema.String,
  middleware: [ReadSession],
  rejects: [NotYours],
}) {}

export const LedgerChangesLive = LedgerChanges.readers({
  scope: Effect.gen(function* () {
    const reader = yield* Reader;

    return reader.account;
  }),
  reject: () => new NotYours(),
});

/** The entity: only stored changes, each delivering the command that recorded it. */
export class EntryRows extends LowAlch.Rows("EntryRows", {
  feed: LedgerChanges,
  row: Entry,
  key: "EntryId",
  from: [Ledger],
  scope: ({ event }) => event.entry.account,
  cause: (event) => event.requestId,
  on: {
    EntrySettled: (event) => {
      if (!event.stored) return undefined;

      if (event.remove) return LowAlch.removed(event.entry.EntryId);

      return LowAlch.upserted(event.entry);
    },
  },
}) {}

export class LedgerWriter extends LowAlch.Projection("LedgerChanges", {
  feed: LedgerChanges,
  entities: [EntryRows],
}) {}

/** The store the policy writes and the query reads. */
export class EntryStore extends Context.Service<
  EntryStore,
  {
    readonly entries: Map<string, Entry>;
    /** Entry keys whose writes the store refuses (settled, but nothing stored). */
    readonly refuse: Set<string>;
    /** Held before each write is stored. */
    gate: Effect.Effect<void>;
  }
>()("Test/EntryStore") {}

export class Persist extends Domain.Policy("Persist", {
  from: [Ledger],
  key: Ledger,
  on: [EntryRecorded],
}) {}

const PersistLive = Persist.toLayer(
  Effect.gen(function* () {
    const store = yield* EntryStore;
    const ledger = yield* Ledger;

    return ({ event }) =>
      Effect.gen(function* () {
        yield* store.gate;

        const stored = !store.refuse.has(event.entry.EntryId);

        if (stored && event.remove) store.entries.delete(event.entry.EntryId);
        else if (stored) store.entries.set(event.entry.EntryId, event.entry);

        yield* ledger
          .send(
            new SettleEntry({
              requestId: event.requestId,
              entry: event.entry,
              remove: event.remove,
              stored,
            }),
            {
              commandId: `settle:${event.requestId}`,
            },
          )
          .pipe(Effect.orDie);
      });
  }),
);

export class Entries extends Domain.Query("Entries", {
  input: { account: Schema.String },
  success: Schema.Struct({ Items: Schema.Array(Entry), Count: Schema.Number }),
}) {}

const EntriesLive = Entries.toLayer(
  Effect.gen(function* () {
    const store = yield* EntryStore;

    return ({ account }) =>
      Effect.sync(() => {
        const Items = [...store.entries.values()]
          .filter((entry) => entry.account === account)
          .sort((a, b) => a.EntryId.localeCompare(b.EntryId));

        return { Items, Count: Items.length };
      });
  }),
);

export class Ledgers extends Domain.Model("Ledgers", {
  aggregates: [Ledger],
  policies: [Persist],
  projections: [LedgerWriter],
  streams: [LedgerChanges],
  queries: [Entries],
}) {}

export class LedgerApi extends Domain.Api("LedgerApi", { model: Ledgers }) {}

/** The declarations under test: wrapped list rows, nested command inputs, deferred settlement. */
export const entries = LowAlch.collection(EntryRows, {
  queries: {
    list: LowAlch.read(Entries)
      .rows((answer) => answer.Items)
      .all(),
  },
  commands: {
    save: LowAlch.updates(SaveEntry, {
      key: (input) => input.value.EntryId,
      fields: (input) => input.value,
      input: (row: Partial<Entry>) => ({
        value: { EntryId: row.EntryId ?? "", text: row.text ?? "" },
      }),
    }),
    drop: LowAlch.deletes(DropEntry, { key: (input) => input.value.EntryId }),
  },
});

/** A fresh, empty store, as a Layer (a story reads it with `world.host.service(EntryStore)`). */
export const entryStore = () =>
  Layer.sync(EntryStore, () =>
    EntryStore.of({ entries: new Map(), refuse: new Set(), gate: Effect.void }),
  );

/** The model's handlers, its feed writer and its feed's readers, over the `EntryStore` service. */
export const ledger = () =>
  Layer.mergeAll(PersistLive, EntriesLive, LedgerWriter.layer, LedgerChangesLive);

/**
 * Hosts the model in memory; `hold` holds every write until its release is called. `api` reads as
 * a reader of `acc-1`; `reader(account)` is an Api client of another account's reader.
 */
export const host = async () => {
  const store = EntryStore.of({ entries: new Map(), refuse: new Set(), gate: Effect.void });

  const model = Ledgers.layer(
    Layer.mergeAll(PersistLive, EntriesLive, LedgerWriter.layer, LedgerChangesLive),
  ).pipe(Layer.provide(Layer.succeed(EntryStore, store)), Layer.provide(Domain.InMemory));

  const hosted = ManagedRuntime.make(model);
  const internals = await hosted.runPromise(Effect.context<Model.Internals>());

  /** The in-process client of a reader of `account`, over the one hosted model. */
  const reader = (account: string) =>
    ManagedRuntime.make(
      LedgerApi.layerClientInProcess.pipe(
        Layer.provide(session(account)),
        Layer.provide(Layer.succeedContext(internals)),
      ),
    );

  const runtime = reader("acc-1");
  const api = await runtime.runPromise(LedgerApi.Client);

  const hold = () => {
    const gate = Effect.runSync(Deferred.make<void>());

    store.gate = Deferred.await(gate);

    return () => {
      store.gate = Effect.void;
      Effect.runSync(Deferred.succeed(gate, undefined));
    };
  };

  /** Writes entries as another client would and waits until they are stored. */
  const seed = async (...rows: ReadonlyArray<Entry>) => {
    for (const row of rows)
      await runtime.runPromise(
        api.SaveEntry({
          account: row.account,
          value: { EntryId: row.EntryId, text: row.text },
        }),
      );

    for (
      let tries = 0;
      tries < 200 && !rows.every((row) => store.entries.has(row.EntryId));
      tries++
    )
      await new Promise((resolve) => setTimeout(resolve, 5));
  };

  return {
    api,
    store,
    hold,
    seed,
    reader,
    dispose: async () => {
      await runtime.dispose();
      await hosted.dispose();
    },
  };
};
