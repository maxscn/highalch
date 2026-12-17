import * as Aggregate from "@alchemy.run/domain/Aggregate";
import type * as Domain from "@alchemy.run/domain";
import {
  getActiveTransaction,
  type CreateOptimisticActionsOptions,
  type DbClient,
  type MutationFnParams,
  type PacedMutationsConfig,
  type Transaction,
} from "@tanstack/db";
import {
  Cause,
  Data,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  type Schema,
} from "effect";
import { handle, type Checked, type Handlers } from "./match";
import { Defect, type TaggedFailure } from "./state";
import {
  Client,
  closedClientError,
  connectionOf,
  current,
  cursorOf,
  read,
  waitKind,
  withEndpointFiber,
  type Connection,
} from "./client";
import * as Rows from "./rows";
import type { Subscription } from "./feed";
import type { Kept, Subset } from "./subset";
import type { Input, Row as Entity } from "./values";

type Row = object;

/** The input of a Domain command. */
export type InputOf<C extends Domain.Command.Any> = Omit<InstanceType<C>, "_tag">;

/** What a Domain command replies. */
export type ReplyOf<C extends Domain.Command.Any> = C["reply"] extends Schema.Top
  ? C["reply"]["Type"]
  : void;

/**
 * The failures every Api command declares that LowAlch rules out: it sends each call with
 * `consistency: "eventual"` (it settles through the feed), and with a command id only that call
 * uses. Either one reaching a call is a bug, so it fails as a `Defect`.
 */
type RuledOut = "CommandIdReused" | "ConsistencyTimeout";

const ruledOut: ReadonlySet<string> = new Set<RuledOut>(["CommandIdReused", "ConsistencyTimeout"]);

/** Everything sending a Domain command can fail with, as its Api client declares it. */
export type ErrorOf<C extends Domain.Command.Any> =
  ReturnType<Domain.Api.CommandClient<C>> extends Effect.Effect<infer _A, infer E, infer _R>
    ? Exclude<Extract<E, TaggedFailure>, { readonly _tag: RuledOut }>
    : never;

/**
 * One call of a command as it is sent: its input, which names the aggregate instance it addresses
 * (the aggregate's `keyOf` reads it). Plain, serialisable data.
 */
export type Call<C extends Domain.Command.Any> = {
  readonly input: InputOf<C>;
};

/** The `metadata` key under which a transaction holds the key of the row its call addresses. */
export const createdKey = "@lowalch/tanstack-db/key";

/** The transaction of an `inserts` command: its metadata holds the created row's key. */
export type Created = Transaction & {
  readonly metadata: { readonly [createdKey]: string };
};

/**
 * The key of the row an `inserts` call created, known before the server answers (for example to
 * navigate to the new record at once).
 */
export const created = (transaction: Created): string => transaction.metadata[createdKey];

/**
 * How a command settled. `Committed`: the server accepted it and the feed delivered every change
 * it caused (or no loaded subset could show it). `Unconfirmed`: the server accepted it, but no
 * feed delivered its change: within the client's `settleTimeout`, or at all (a client that does
 * not follow its feeds, a feed that failed); its loaded subsets reload instead.
 */
export type Settled<A> = Data.TaggedEnum<{
  Committed: { readonly reply: A; readonly stream: string; readonly version: number };
  Unconfirmed: { readonly reply: A; readonly stream: string; readonly version: number };
}>;

export interface SettledDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: Settled<this["A"]>;
}

const settled = Data.taggedEnum<SettledDefinition>();

/** The constructors of a settled command (the story kit's view helpers use them). */
export const Settled = settled;

/**
 * What the server answered when it committed a command, before the feed confirmed it: its reply
 * and its `stream` and `version` (Domain's receipt, a read's `atLeast`).
 */
export type Receipt<A> = {
  readonly _tag: "Receipt";
  readonly reply: A;
  readonly stream: string;
  readonly version: number;
};

/** The receipt of each call started on a client, by its transaction. */
const receipts = new WeakMap<Transaction, Effect.Effect<Receipt<unknown>, TaggedFailure>>();

/**
 * A call's receipt, by the transaction its command returned: resolved as soon as the server
 * committed it, and rejected with the original rejection as `when("settled")` is. The call keeps
 * settling, its optimistic edit showing until then.
 */
export const receipt = <A = unknown>(transaction: Transaction): Promise<Receipt<A>> => {
  const answer = receipts.get(transaction);

  if (!answer) return Promise.reject(new Error("LowAlch: this transaction is not a command call"));

  return Effect.runPromiseExit(answer).then((exit) => {
    if (Exit.isSuccess(exit))
      // SAFETY: the caller names the reply of the command that returned the transaction.
      return exit.value as Receipt<A>;

    throw Cause.squash(exit.cause);
  });
};

const receiptOf = <A>(written: {
  readonly reply: A;
  readonly stream: string;
  readonly version: number;
}): Receipt<A> => ({
  _tag: "Receipt",
  reply: written.reply,
  stream: written.stream,
  version: written.version,
});

/** The reactions of one call: one handler per rejection tag or `anyOf` key, else `orElse`. */
export type Callbacks<A, E extends TaggedFailure, K extends string, H> = {
  /** The transaction's id, which is also the Domain `commandId` (idempotent on resend). */
  readonly id?: string;
  readonly onCommitted?: (value: Settled<A>) => void;
  readonly onRejected?: Checked<E, K> & H;
};

/** A command bound to its options, as `with` returns it. */
export type Options<A, E extends TaggedFailure> = {
  /** The client to run on instead of the one the `Provider` registered (tests, several accounts). */
  readonly client?: DbClient;
  readonly onCommitted?: (value: Settled<A>) => void;
  readonly onRejected?: Readonly<Partial<Record<string, (error: E) => void>>>;
};

/** How a declaration addresses and edits rows optimistically: the entity, and one call's edit. */
export type Edit = {
  readonly entity: Option.Option<Rows.Any>;
  readonly inserts?: boolean;
  /**
   * Resolves one call from its input: the key of the row it addresses (`known` when it is already
   * chosen, e.g. a create replayed by `mutationFn`) and the input it sends.
   */
  readonly resolve: (input: Input, known: Option.Option<string>) => CallOf;
  /** Applies the call to the ready subsets; returns how many edits it made. */
  readonly apply: (subsets: ReadonlyArray<Subset>, call: CallOf) => number;
  /**
   * For `inserts` whose key the server takes (the input carries it in its key field): the row a
   * call creates, as it shows before the server's arrives. A create under a provisional key has
   * none, and settles at the feed even with `settle: "commit"`.
   */
  readonly created?: (call: CallOf) => Row;
  /** For `updates`: the input a paced call sends for a merged row. */
  readonly paced: Option.Option<(row: Entity) => Input>;
};

/** A resolved call, as the runtime handles it: what is sent, and the row key it addresses. */
export type CallOf = {
  readonly input: Input;
  /** The key of the row the call addresses (empty for a command with no rows). */
  readonly key: string;
};

const none = () => {};

/** A failure LowAlch rules out, as the `Defect` it is; any other failure as it is. */
const ruled = (name: string, error: TaggedFailure): TaggedFailure | Defect => {
  if (!ruledOut.has(error._tag)) return error;

  return new Defect({ name, cause: Cause.fail(error) });
};

const typed = (error: unknown): error is TaggedFailure =>
  !(error instanceof Defect) && Predicate.hasProperty(error, "_tag");

/** The aggregate an entity maps directly whose commands include `command`, if any. */
const aggregateOf = (entity: Rows.Any, command: Domain.Command.Any) =>
  entity.writer.from.find(
    (source): source is Aggregate.Any =>
      source.kind === "Aggregate" && source.definition.commands.includes(command),
  );

/**
 * Shows a command's committed events, as its reply carries them, in the ready subsets of every
 * entity that maps them from the command's aggregate into this client's scope, held until the feed
 * delivers them. An entity whose changes arrive later (`cause`) waits for the feed.
 */
const showReplied = (
  connection: Connection,
  subsets: ReadonlyArray<Subset>,
  command: Domain.Command.Any,
  call: CallOf,
  receipt: { readonly stream: string; readonly version: number },
  events: ReadonlyArray<Rows.WriterPayload>,
  commandId: string,
) => {
  const at = DateTime.makeUnsafe(connection.clock.currentTimeMillisUnsafe());
  const instance = new command(call.input);
  const known = new Map<string, ReadonlyArray<Rows.Change<Row>>>();

  const changesOf = (entity: Rows.Any): ReadonlyArray<Rows.Change<Row>> => {
    const aggregate = aggregateOf(entity, command);
    if (!aggregate || entity.rows.deferred) return [];

    // The instance the server routed the command to: the aggregate's `keyOf` of its input.
    const id = Aggregate.targetOf(aggregate, instance);
    if (id === undefined) return [];

    const name = aggregate.aggregateName;
    const source = Aggregate.makeRef(aggregate, id);
    const first = receipt.version - events.length + 1;

    return events.flatMap((event, index) => {
      if (!entity.writer.handles(name, Rows.tagOf(event))) return [];

      const input = {
        event,
        source,
        state: undefined,
        envelope: {
          id,
          stream: receipt.stream,
          seq: first + index,
          at,
          commandId,
          correlationId: commandId,
        },
      };

      if (entity.writer.scope(name, input) !== connection.scope) return [];

      return entity.writer.changes(name, input);
    });
  };

  for (const subset of subsets) {
    const name = subset.entity.entityName;
    const changes = known.get(name) ?? changesOf(subset.entity);

    known.set(name, changes);
    subset.confirm(changes, commandId);
  }
};

/**
 * The rows a call's optimistic edit left, by key, and the keys it created: what its transaction
 * holds, and a create's row also when no loaded subset took it.
 */
const keptOf = (transaction: Transaction, edit: Edit, call: CallOf): Kept => {
  const changes = new Map<string, Rows.Change<Row>>();
  const created = new Set<string>();

  if (edit.created) {
    changes.set(call.key, Rows.upserted(edit.created(call)));
    created.add(call.key);
  }

  for (const mutation of transaction.mutations) {
    const key = String(mutation.key);

    if (mutation.type === "delete") {
      changes.set(key, Rows.removed(key));
      created.delete(key);

      continue;
    }

    if (mutation.type === "insert") created.add(key);

    changes.set(key, Rows.upserted(mutation.modified as Row));
  }

  return { changes: [...changes.values()], created };
};

/**
 * Keeps a call that settles at its commit (`settle: "commit"`) shown: its rows stay in the ready
 * subsets of its entity, and in those that turn ready later, until the feed confirms the call (it
 * delivered its change or passed the stream's cursor after it) or the settle timeout passes.
 */
const keepCommitted = (
  connection: Connection,
  entity: Rows.Any,
  waiter: ReturnType<Subscription["settle"]> | undefined,
  receipt: { readonly stream: string; readonly version: number },
  kept: Kept,
  commandId: string,
) => {
  const released = Deferred.makeUnsafe<void>();
  const until = Deferred.await(released);

  connection.committed.set(commandId, { entity: entity.entityName, kept, released: until });

  for (const subset of connection.ready(entity.entityName)) subset.keep(kept, commandId, until);

  const confirmed = Effect.gen(function* () {
    // No feed listens yet: only the settle timeout ends what the call keeps.
    if (!waiter) {
      return yield* Effect.sleep(connection.settleTimeout).pipe(
        Effect.provideService(waitKind, "settle"),
      );
    }

    // A deferred change can only be confirmed by its delivery.
    if (!entity.rows.deferred) {
      const peek = withEndpointFiber(
        connection.peek(entity.feed.streamName, {
          atLeast: { stream: receipt.stream, version: receipt.version },
        }),
        (latest) => Effect.map(latest, (entry) => waiter.passed(cursorOf(entry))),
      );

      yield* Effect.forkScoped(Effect.ignoreCause(peek));
    }

    yield* waiter.confirmed.pipe(
      Effect.timeoutOption(connection.settleTimeout),
      Effect.provideService(waitKind, "settle"),
    );
  }).pipe(
    Effect.scoped,
    Effect.ensuring(
      Effect.sync(() => {
        waiter?.cancel();
        connection.committed.delete(commandId);
        Deferred.doneUnsafe(released, Exit.void);
      }),
    ),
  );

  connection.fork(confirmed);
};

/**
 * Sends one call with `commandId` and settles once the feed delivered its change, the feed
 * passed the stream's cursor after it (a change the feed does not carry), or the timeout.
 */
export const persist = <A>(
  connection: Connection,
  command: Domain.Command.Any,
  edit: Edit,
  call: CallOf,
  commandId: string,
  onReply: (receipt: Receipt<A>) => void = none,
) =>
  read(
    command.tag,
    Effect.gen(function* () {
      const entity = Option.getOrUndefined(edit.entity);
      const feed = entity && connection.feeds.get(entity.feed.streamName);
      const waiter = feed?.active && feed.settle(commandId);

      connection.sending(commandId);
      // Set once a call settled at its commit hands its waiter on to `keepCommitted`.
      let kept = false;

      return yield* Effect.gen(function* () {
        const answer = yield* connection.awaitReply(
          connection
            .command(command.tag, call.input, { commandId, consistency: "eventual" })
            .pipe(Effect.catch((error) => Effect.fail(ruled(command.tag, error)))),
        );

        if (Option.isNone(answer)) return Option.none<Settled<A>>();

        const written = answer.value;

        connection.wrote(written.commits ?? [{ stream: written.stream, version: written.version }]);
        // SAFETY: the command's reply schema decoded the reply.
        const receipt = { ...written, reply: written.reply as A };

        onReply(receiptOf(receipt));

        if (!entity) return Option.some(settled.Committed(receipt));

        const started = connection.unsettled.get(commandId);

        // Whatever path settles it, a reload keeps the rows a commit left: a create's row, a later
        // edit of it, or its removal (`recent`).
        if (started && connection.settleAt === "commit")
          connection.recent.kept(entity, commandId, started.kept(), connection.recently);

        const replied = Rows.eventsOf(command, receipt.reply);

        // The reply carries the command's events, from which the entity's own rows follow: they
        // show now in every entity whose entries of the command have not arrived yet.
        if (
          Option.isSome(replied) &&
          waiter &&
          feed &&
          !entity.rows.deferred &&
          aggregateOf(entity, command)
        ) {
          const pending = feed.shown.filter((subset) => !waiter.reached(subset.entity.entityName));

          showReplied(connection, pending, command, call, receipt, replied.value, commandId);

          return Option.some(settled.Committed(receipt));
        }

        // Settled at its commit: its rows stay shown while the feed catches up. A create under a
        // provisional key waits for the feed, which delivers the row under the server's key.
        if (
          connection.live &&
          connection.settleAt === "commit" &&
          started &&
          (!edit.inserts || edit.created)
        ) {
          // The feed beat the reply: its subsets show the server's rows, which the call's own
          // optimistic rows must not cover again.
          if (waiter && waiter.reached(entity.entityName))
            return Option.some(settled.Committed(receipt));

          kept = true;
          keepCommitted(
            connection,
            entity,
            waiter || undefined,
            receipt,
            started.kept(),
            commandId,
          );

          return Option.some(settled.Committed(receipt));
        }

        // No feed can confirm it (not followed, or failed): only a reload shows the change.
        if (!waiter) {
          const shown = connection.ready(entity.entityName);

          if (shown.length === 0) return Option.some(settled.Committed(receipt));

          for (const subset of shown) subset.schedule();

          return Option.some(settled.Unconfirmed(receipt));
        }

        // A deferred change can only be confirmed by its delivery.
        if (!entity.rows.deferred) {
          const peek = withEndpointFiber(
            connection.peek(entity.feed.streamName, {
              atLeast: { stream: receipt.stream, version: receipt.version },
            }),
            (latest) => Effect.map(latest, (entry) => waiter.passed(cursorOf(entry))),
          );

          // The live feed can still confirm the command if this optional cursor check fails.
          yield* Effect.forkScoped(Effect.ignoreCause(peek));
        }

        const confirmed = yield* waiter.confirmed.pipe(
          Effect.timeoutOption(connection.settleTimeout),
          Effect.provideService(waitKind, "settle"),
        );

        if (Option.getOrElse(confirmed, () => false))
          return Option.some(settled.Committed(receipt));

        for (const subset of connection.ready(entity.entityName)) subset.schedule();

        return Option.some(settled.Unconfirmed(receipt));
      }).pipe(
        Effect.scoped,
        Effect.ensuring(
          Effect.sync(() => {
            if (waiter && !kept) waiter.cancel();
          }),
        ),
      );
    }),
  ).pipe(
    Effect.flatMap((answer) => {
      if (Option.isNone(answer))
        return Effect.die(new Error("LowAlch client closed before the server replied"));

      return Effect.succeed(answer.value);
    }),
  );

/** The commands declared in this module graph, by `<entity>/<declared name>`: what a queue replays. */
const registry = new Map<string, { readonly command: Domain.Command.Any; readonly edit: Edit }>();

const names = new WeakMap<Edit, string>();

/** The declared command a stored call names, once its module loaded. */
export const declaredAs = (name: string) => Option.fromUndefinedOr(registry.get(name));

/** A declaration's command: built, and known by name to a durable queue. */
export const declare = <C extends Domain.Command.Any>(
  command: C,
  edit: Edit,
  declared: string,
): Command<C> => {
  const entity = Option.match(edit.entity, {
    onNone: () => "",
    onSome: (rows) => rows.entityName,
  });

  names.set(edit, `${entity}/${declared}`);
  registry.set(`${entity}/${declared}`, { command, edit });

  return make(command, edit);
};

/**
 * Sends one call: at once, or through the client's durable queue when it has one. Either way it
 * settles as `persist` does, and fails with the original typed error.
 */
const send = <A>(
  connection: Connection,
  command: Domain.Command.Any,
  edit: Edit,
  call: CallOf,
  commandId: string,
  onReply?: (receipt: Receipt<A>) => void,
): Effect.Effect<Settled<A>, TaggedFailure | Defect> =>
  Option.match(connection.queue, {
    // A queued call's reply is not seen: its receipt comes when it settles.
    onNone: () => persist<A>(connection, command, edit, call, commandId, onReply),
    onSome: (queue) =>
      Effect.tryPromise({
        try: () => queue.send({ ...call, commandId, name: names.get(edit) ?? command.tag }),
        // SAFETY: a queue rejects with what `persist` failed with, or a closed client's error.
        catch: (cause) => cause as TaggedFailure | Defect,
        // SAFETY: a queue resolves with what `persist` settled with.
      }).pipe(Effect.map((value) => value as Settled<A>)),
  });

/** Runs the reactions of a settled call. */
const react = <A, E extends TaggedFailure>(
  exit: Exit.Exit<Settled<A>, E>,
  options: Options<A, E>,
) =>
  Exit.match(exit, {
    onSuccess: (value) => options.onCommitted?.(value),
    onFailure: (cause) =>
      Option.map(Cause.findErrorOption(cause), (error) => {
        const handlers = options.onRejected;

        if (handlers && (handlers[error._tag] || handlers["orElse"])) handle(error, handlers);
      }),
  });

const predict = (
  connection: Connection,
  command: Domain.Command.Any,
  edit: Edit,
  call: CallOf,
  subsets: ReadonlyArray<Subset>,
  commandId: string,
) => {
  const entity = Option.getOrUndefined(edit.entity);
  if (!entity?.rows.state) return;

  const aggregate = aggregateOf(entity, command);
  if (!aggregate) return;

  const row = subsets
    .map((subset) => subset.collection.get(call.key))
    .find((row) => row !== undefined);
  if (!row && !edit.inserts) return;

  let state = aggregate.definition.initial;
  if (row) state = entity.rows.state(row);

  const instance = new command(call.input);
  // The instance the server routes the command to: the aggregate's `keyOf` of its input.
  const id = Aggregate.targetOf(aggregate, instance);
  if (id === undefined) return;

  const prediction = Aggregate.predict(aggregate, state, instance, {
    now: DateTime.makeUnsafe(connection.clock.currentTimeMillisUnsafe()),
    commandId,
    context: connection.context,
  });
  if (prediction._tag === "Rejected") return prediction;
  if (prediction._tag === "Unpredictable") return;

  const source = Aggregate.makeRef(aggregate, id);
  const field = entity.rows.key;
  const changes = prediction.events.flatMap((event, index) =>
    entity.writer.changes(aggregate.aggregateName, {
      event,
      source,
      state: undefined,
      envelope: prediction.envelopes[index]!,
    }),
  );
  if (
    edit.inserts &&
    changes.some(
      (change) => change._tag === "Upserted" && Reflect.get(change.row, field) !== call.key,
    )
  )
    return;

  return {
    _tag: "Accepted" as const,
    apply: () => {
      for (const change of changes) {
        for (const subset of subsets) {
          if (change._tag === "Removed") {
            if (subset.collection.has(change.key)) subset.collection.delete(change.key);
            continue;
          }
          const row = change.row as Entity;
          const key = String(Reflect.get(row, field));
          if (subset.collection.has(key)) {
            subset.collection.update(key, (draft) => {
              for (const name of Object.keys(draft)) {
                if (name !== field && !Object.hasOwn(row, name))
                  Reflect.deleteProperty(draft, name);
              }
              for (const [name, value] of Object.entries(row)) {
                if (name !== field) Reflect.set(draft, name, value);
              }
            });
          } else if (subset.accepts(row)) subset.collection.insert(row);
        }
      }
    },
  };
};

/**
 * Shows an unsettled call's edit on a subset that turned ready after the call was sent (a page
 * opened on a row just created), until the call settles and the subset's next answer is written,
 * or the settle timeout passes: the read model the answer comes from may lag the feed.
 */
const show = (
  connection: Connection,
  db: DbClient,
  edit: Edit,
  call: CallOf,
  sent: Transaction,
  subset: Subset,
) => {
  const answered = Effect.promise(() => subset.refresh()).pipe(
    Effect.timeoutOption(connection.settleTimeout),
    Effect.provideService(waitKind, "settle"),
  );

  const shown = db.createTransaction({
    autoCommit: false,
    mutationFn: () =>
      sent.when("settled").then(() => Effect.runPromise(Fiber.join(connection.fork(answered)))),
  });

  try {
    shown.mutate(() => edit.apply([subset], call));
  } catch {
    // An edit this subset cannot take: the call settles all the same.
    shown.rollback();

    return;
  }

  void shown.commit().catch(none);
};

/**
 * Starts one call on a client: one TanStack DB transaction whose id is the `commandId`, holding
 * the optimistic edit; it commits when the call settles and rolls back with the original error
 * when it is rejected. A call that edits no loaded row runs the command beside an empty
 * transaction, which settles the same way.
 */
const start = <A, E extends TaggedFailure>(
  db: DbClient,
  command: Domain.Command.Any,
  edit: Edit,
  input: Input,
  options: Options<A, E> & { readonly id?: string },
) => {
  const connection = connectionOf(db);
  const call = Option.liftPredicate(connection, (client) => !client.closingOrClosed).pipe(
    Option.map(() => edit.resolve(input, Option.none())),
    Option.getOrUndefined,
  );
  let value: Option.Option<Settled<A>> = Option.none();

  const persisted = Deferred.makeUnsafe<Settled<A>, TaggedFailure | Defect>();
  const outcome = Deferred.makeUnsafe<Settled<A>, E>();
  const receipt = Deferred.makeUnsafe<Receipt<A>, E>();

  const transaction = db.createTransaction({
    id: options.id,
    autoCommit: false,
    metadata: { [createdKey]: call?.key ?? "" },
    mutationFn: () => Effect.runPromise(Deferred.await(persisted)),
  });

  const subsets = Option.match(edit.entity, {
    onNone: () => [],
    onSome: (entity) => connection.ready(entity.entityName),
  });

  let prediction: ReturnType<typeof predict>;
  try {
    if (call) {
      prediction = predict(connection, command, edit, call, subsets, transaction.id);
      if (prediction?._tag === "Accepted") transaction.mutate(prediction.apply);
      else if (!prediction) transaction.mutate(() => edit.apply(subsets, call));
    }
  } catch (cause) {
    transaction.rollback();

    throw cause;
  }

  const finish = (exit: Exit.Exit<Settled<A>, E>) => {
    connection.unsettled.delete(transaction.id);
    Deferred.doneUnsafe(outcome, exit);
    // A call whose reply was not seen (a queued call, a closed client) answers when it settles.
    Deferred.doneUnsafe(receipt, Exit.map(exit, receiptOf));

    // A reaction that throws is the consumer's bug: log it, and leave the settlement as it is.
    try {
      react(exit, options);
    } catch (cause) {
      Effect.runFork(Effect.logError("LowAlch: a command's reaction threw", Cause.die(cause)));
    }
  };

  // TanStack publishes its settlement through this promise, including conflicting rollbacks.
  void transaction.when("settled").then(
    () =>
      finish(
        Option.match(value, {
          onNone: () => Exit.die(new Error(`${command.tag} settled without a result`)),
          onSome: Exit.succeed,
        }),
      ),
    (cause) => {
      if (!typed(cause)) return finish(Exit.die(cause));

      // SAFETY: a typed failure of the call is one of the command's declared errors.
      finish(Exit.fail(cause as E));
    },
  );

  const result = {
    transaction,
    outcome: Deferred.await(outcome),
    receipt: Deferred.await(receipt),
  };

  receipts.set(transaction, result.receipt);

  if (!call || connection.closingOrClosed) {
    transaction.rollback({ error: closedClientError() });

    return result;
  }

  if (prediction?._tag === "Rejected") {
    // Domain rejections are Error instances.
    transaction.rollback({ error: prediction.rejection as unknown as Error });
    return result;
  }

  const hasEdits = transaction.mutations.length > 0;

  Option.map(edit.entity, (entity) =>
    connection.unsettled.set(transaction.id, {
      entity: entity.entityName,
      show: (subset) => show(connection, db, edit, call, transaction, subset),
      kept: () => keptOf(transaction, edit, call),
    }),
  );

  connection.forkCommand(
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        send<A>(connection, command, edit, call, transaction.id, (written) =>
          Deferred.doneUnsafe(receipt, Exit.succeed(written)),
        ),
      );

      if (Exit.isSuccess(exit)) value = Option.some(exit.value);

      if (hasEdits) Deferred.doneUnsafe(persisted, exit);
      else if (Exit.isSuccess(exit)) void transaction.commit().catch(none);
      // SAFETY: Domain errors and LowAlch defects are Error instances.
      else transaction.rollback({ error: Cause.squash(exit.cause) as Error });

      yield* Effect.exit(Deferred.await(outcome));
    }),
  );

  if (hasEdits) void transaction.commit().catch(none);

  return result;
};

/** Rejects before running an optimistic action on a closing client. */
const rejectClosed = (connection: Connection, transaction: Transaction | undefined) => {
  if (!connection.closingOrClosed) return false;

  const error = closedClientError();

  if (!transaction) throw error;

  transaction.rollback({ error });

  return true;
};

/**
 * A command's calls, as a callable that returns TanStack DB's native transaction. Calls take only
 * the command's input (`I`: an `inserts` call may leave out the created row's key field).
 */
export type Command<
  C extends Domain.Command.Any,
  Extra = {},
  T extends Transaction = Transaction,
  I = InputOf<C>,
> = Extra & {
  /**
   * Applies the optimistic edit and sends the command; returns the transaction, which settles
   * when the feed delivered the change and rejects `when("settled")` with a typed rejection.
   */
  <const K extends string = never, H extends Handlers<ErrorOf<C>, K> = Handlers<ErrorOf<C>, K>>(
    input: I,
    callbacks?: Callbacks<ReplyOf<C>, ErrorOf<C>, K, H>,
  ): T;
  /** The command with a client and default reactions. */
  readonly with: <
    const K extends string = never,
    H extends Handlers<ErrorOf<C>, K> = never,
  >(options: {
    readonly client?: DbClient;
    readonly onCommitted?: (value: Settled<ReplyOf<C>>) => void;
    readonly onRejected?: Checked<ErrorOf<C>, K> & H;
  }) => Command<C, Extra, T, I>;
  /** The call as an Effect with the command's typed error channel. */
  readonly effect: (input: I) => Effect.Effect<Settled<ReplyOf<C>>, ErrorOf<C>>;
  /**
   * The call's outcome as a promise of a value for `match`, to await in code that is not an
   * Effect (a React transition, a form's submit). It never rejects for a typed error; a defect
   * rejects, as does a call on a closing or closed client. The optimistic edit is applied before
   * it returns.
   */
  readonly result: (input: I) => Promise<Settled<ReplyOf<C>> | ErrorOf<C>>;
  /**
   * The call's receipt as a promise, resolved as soon as the server committed it (its reply),
   * before the feed confirms it: to move on at once, such as opening a created row. The call keeps
   * settling as `result` does, and its optimistic edit shows until then, also on subsets that load
   * meanwhile. It never rejects for a typed error, which it resolves with; a defect rejects. A
   * queued call (offline) resolves when it settles.
   */
  readonly receipt: (input: I) => Promise<Receipt<ReplyOf<C>> | ErrorOf<C>>;
  /**
   * `onMutate` and `mutationFn` for TanStack DB's `createOptimisticAction`. The transaction's
   * `metadata` holds the addressed row's key, as for a direct call.
   */
  readonly options: CreateOptimisticActionsOptions<I>;
};

/** A command whose calls can be paced: `usePacedMutations` merges calls into one transaction. */
export type Paced<C extends Domain.Command.Any> = Command<
  C,
  {
    /**
     * `onMutate` and `mutationFn` for `usePacedMutations` (add a `strategy`). The `mutationFn`
     * sends one command per edited row, its input read from the row's key and the fields the
     * merged calls changed (those that are input fields, or the declaration's `input(row)`), with
     * the command id
     * `<transaction id>:<row key>`.
     */
    readonly paced: Omit<PacedMutationsConfig<InputOf<C>>, "strategy">;
  }
>;

/** Builds a command's callable over its declaration's edit. */
export const make = <C extends Domain.Command.Any>(
  command: C,
  edit: Edit,
  bound: Options<ReplyOf<C>, ErrorOf<C>> = {},
): Command<C> => {
  type A = ReplyOf<C>;

  type E = ErrorOf<C>;

  const clientOf = () => bound.client ?? current();

  const call = (
    input: InputOf<C>,
    callbacks: Options<A, E> & { readonly id?: string } = {},
  ): Transaction =>
    start<A, E>(clientOf(), command, edit, input, {
      id: callbacks.id,
      onCommitted: callbacks.onCommitted ?? bound.onCommitted,
      onRejected: callbacks.onRejected ?? bound.onRejected,
    }).transaction;

  const effect = (input: InputOf<C>) =>
    Effect.gen(function* () {
      const provided = yield* Effect.serviceOption(Client);
      const db = bound.client ?? Option.getOrElse(provided, current);

      return yield* start<A, E>(db, command, edit, input, bound).outcome;
    }).pipe(Effect.withSpan(`LowAlch.command ${command.tag}`));

  const options: CreateOptimisticActionsOptions<InputOf<C>> = {
    onMutate: (input) => {
      const db = clientOf();
      const connection = connectionOf(db);
      const active = getActiveTransaction();

      if (rejectClosed(connection, active)) return;

      const call = edit.resolve(input, Option.none());

      // `mutationFn` replays the call with the same key (a create's key is chosen here).
      if (active) active.metadata[createdKey] = call.key;

      const subsets = Option.match(edit.entity, {
        onNone: () => [],
        onSome: (entity) => connection.ready(entity.entityName),
      });

      if (edit.apply(subsets, call) > 0) return;
      if (rejectClosed(connection, active)) return;

      // An empty transaction never runs its `mutationFn`: the command runs beside it.
      const id = active?.id ?? crypto.randomUUID();

      connection.forkCommand(
        send<A>(connection, command, edit, call, id).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) react<A, E>(Exit.succeed(exit.value), bound);
              else {
                const error = Cause.findErrorOption(exit.cause);

                if (Option.isSome(error) && typed(error.value))
                  react<A, E>(Exit.fail(error.value as E), bound);
              }
            }),
          ),
        ),
      );
    },
    mutationFn: (input, params: MutationFnParams) => {
      const connection = connectionOf(clientOf());
      const key = params.transaction.metadata[createdKey];
      const known = Option.liftPredicate(key, Predicate.isString);
      const call = edit.resolve(input, known);

      return connection.runMutation(
        send<A>(connection, command, edit, call, params.transaction.id),
        params.transaction,
      );
    },
  };

  const rebind = (next: Options<A, E>) => make(command, edit, { ...bound, ...next });

  const callable = Object.assign(call, {
    with: rebind,
    effect,
    // The executor runs now: the edit shows before `result` returns, and a throw rejects.
    result: (input: InputOf<C>) => {
      const settled = new Promise<Settled<A> | E>((resolve, reject) => {
        const { outcome } = start<A, E>(clientOf(), command, edit, input, bound);

        Effect.runPromise(Effect.catch(outcome, Effect.succeed)).then(resolve, reject);
      });

      // A caller that never awaits it must not get an unhandled rejection; one that does still
      // receives the defect.
      settled.catch(none);

      return settled;
    },
    receipt: (input: InputOf<C>) => {
      const answered = new Promise<Receipt<A> | E>((resolve, reject) => {
        const { receipt } = start<A, E>(clientOf(), command, edit, input, bound);

        Effect.runPromise(Effect.catch(receipt, Effect.succeed)).then(resolve, reject);
      });

      answered.catch(none);

      return answered;
    },
    options,
    paced: Option.getOrUndefined(
      Option.map(edit.paced, (inputOf) => pace(command, edit, inputOf, clientOf)),
    ),
  });

  // SAFETY: `with` and the callable check their handlers by type; at runtime handlers are a
  // record of reactions, which is what `start` reads.
  return callable as never;
};

/**
 * The paced variant of an `updates` command. Each call resolves its row key as a direct call does;
 * the merged transaction sends one command per row, its input built from the merged row.
 */
const pace = <C extends Domain.Command.Any>(
  command: C,
  edit: Edit,
  inputOf: (row: Entity) => Input,
  clientOf: () => DbClient,
): Omit<PacedMutationsConfig<InputOf<C>>, "strategy"> => {
  return {
    onMutate: (input) => {
      const connection = connectionOf(clientOf());

      const transaction = getActiveTransaction();

      if (rejectClosed(connection, transaction)) return;

      const call = edit.resolve(input, Option.none());

      Option.map(edit.entity, (entity) => edit.apply(connection.ready(entity.entityName), call));

      if (!rejectClosed(connection, transaction) && transaction) connection.trackPaced(transaction);
    },
    mutationFn: ({ transaction }) => {
      const connection = connectionOf(clientOf());
      const rows = new Map<string, Row>();

      // Only the fields the merged calls changed are sent, with the row's key.
      const field = Option.match(edit.entity, {
        onNone: () => "",
        onSome: (entity) => entity.rows.key,
      });

      for (const mutation of transaction.mutations)
        rows.set(String(mutation.key), {
          ...rows.get(String(mutation.key)),
          ...mutation.changes,
          [field]: mutation.key,
        });

      return connection.runMutation(
        Effect.all(
          [...rows].map(([key, row]) => {
            const resolved = edit.resolve(inputOf(row), Option.some(key));

            return Effect.exit(
              send(connection, command, edit, resolved, `${transaction.id}:${key}`),
            );
          }),
          { concurrency: "unbounded" },
        ).pipe(Effect.flatMap((exits) => Effect.all(exits))),
        transaction,
      );
    },
  };
};
