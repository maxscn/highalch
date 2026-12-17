import type * as Domain from "@alchemy.run/domain";
import type { Collection, SyncConfig } from "@tanstack/db";
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Equal,
  Exit,
  type Fiber,
  Option,
  Predicate,
  Pull,
  Schedule,
  Scope,
  Stream,
} from "effect";
import type { Defect, TaggedFailure } from "./state";
import { cursorOf, failureOf, read, waitKind, type Connection } from "./client";
import { subscriptionOf, type Delivered, type Subscription } from "./feed";
import * as Rows from "./rows";
import { apply, rebase, settle } from "./sync-rows";
import { keyOf, type Answer, type Input, type Row } from "./values";

// Query-decided subsets patch every delivered entry and debounce a re-ask. Replay the changes
// since the last clean answer, keeping shown rows the answer omits. Discard at most two answers
// overtaken by the feed, then write a snapshot. Three progressively delayed corrections bound
// how long the feed can override a lagging answer. Explicit reloads start with a clean slate.
// A slower read model can still answer stale, and an omitted new row waits for another change
// or reload. One query runs at a time, with one waiting request that can preempt retry backoff
// after its debounce. Rule-based subsets keep cursor-based settlement and only re-ask on
// explicit reload. Subsets with live disabled never request a reload on their own.

type Params = Parameters<SyncConfig<Row, string>["sync"]>[0];

/** Which rows a subset holds: one Domain query's answer for one input, and its membership rule. */
export type Spec = {
  readonly entity: Rows.Any;
  readonly query: Domain.Query.Any;
  readonly input: Input;
  readonly page: { readonly after?: string; readonly take?: number };
  /** Whether a row belongs to this subset. Without a rule, the query decides. */
  readonly rule: Option.Option<(row: Row, input: Input) => boolean>;
  /** Reads the rows of one answer, when the declaration selects them with `.rows()`. */
  readonly select: Option.Option<(answer: Answer) => ReadonlyArray<Row>>;
  /** Served views or streams whose changes re-ask the query, each at its key (`.follows()`). */
  readonly follows: ReadonlyArray<{ readonly name: string; readonly key: string }>;
};

/**
 * The rows a call's optimistic edit left, as it committed: each row's change, and the keys it
 * created (shown in a subset with no rule, as a pending insert is).
 */
export type Kept = {
  readonly changes: ReadonlyArray<Rows.Change<Row>>;
  readonly created: ReadonlySet<string>;
};

type Reason = "feed" | "reload" | "correction";

type Request = {
  reason: Reason;
  readonly elapsed: Deferred.Deferred<void>;
  timer?: Fiber.Fiber<void>;
};

/**
 * A query's answer as rows: what `select` reads, a page's entries, an array, or one row (none for
 * `null`).
 */
export const rowsOf = (
  query: Domain.Query.Any,
  result: Answer | null,
  select: Option.Option<(answer: Answer) => ReadonlyArray<Row>> = Option.none(),
): ReadonlyArray<Row> => {
  if (result === null) return [];

  if (Option.isSome(select)) return select.value(result);

  if (query.definition.paged && Predicate.hasProperty(result, "entries"))
    // SAFETY: a paged query answers `{ entries, cursor }` with one row per entry.
    return result.entries as ReadonlyArray<Row>;

  if (Array.isArray(result)) return result;

  return [result];
};

/** One collection's sync run, with one query worker for its entire lifetime. */
export class Subset {
  ready = false;
  private readonly scope: Scope.Closeable;
  private readonly reported: Array<TaggedFailure | Defect> = [];
  private synced = new Map<string, Row>();
  private triggers: Array<Delivered> = [];
  /**
   * Changes a command's reply confirmed, by key, shown over older entries until the feed delivers
   * the command; `dropped` once an older entry was left out for it.
   */
  private readonly held = new Map<
    string,
    {
      readonly entry: Delivered;
      dropped: boolean;
      /**
       * Kept over answers (a read model still catching up) until one holds it: a committed call's
       * created row, released before an answer held it, or this client's own change the feed
       * delivered (`delivered`), which the answer must hold as the feed did.
       */
      awaiting: boolean;
      readonly delivered?: boolean;
      /**
       * Restored after a reload (`recent`): an answer that waited for this client's writes holds
       * the row's fate, so it ends the hold even without the row (deleted, or moved out).
       */
      readonly restored?: boolean;
    }
  >();
  private deliveries = 0;
  private buffer: Array<Delivered> | undefined;
  private discarded = 0;
  private corrections = 0;
  private pending: Request | undefined;
  private queued = Deferred.makeUnsafe<Request>();
  private feed: Subscription | undefined;
  private readonly release: () => void;
  private stopping: Promise<void> | undefined;
  /** One per followed read: done once it showed its value, or failed, so the first ask is not older. */
  private readonly based: Array<Deferred.Deferred<void>> = [];
  /** Waiting for the next answer to be written (`refresh`). */
  private readonly answers: Array<() => void> = [];

  constructor(
    private readonly connection: Connection,
    private readonly spec: Spec,
    private readonly params: Params,
  ) {
    this.scope = connection.openScope();
    this.release = connection.register(spec.entity.entityName, this);
  }

  get entity(): Rows.Any {
    return this.spec.entity;
  }

  /** Whether this subset's query waits for read models (`waitsFor`), so it can read this client's writes. */
  get waits() {
    return (this.spec.query.definition.waitsFor ?? []).length > 0;
  }

  get collection(): Collection<Row, string> {
    return this.params.collection;
  }

  keyOf = (row: Row): string => keyOf(this.spec.entity.rows.key, row);

  accepts = (row: Row) => Option.getOrElse(this.member(row), () => true);

  member = (row: Row) => Option.map(this.spec.rule, (rule) => rule(row, this.spec.input));

  private get byQuery() {
    return Option.isNone(this.spec.rule);
  }

  start = () => {
    if (this.connection.live) {
      this.feed = subscriptionOf(this.connection, this.spec.entity.feed);
      this.feed.acquire(this);
    }

    if (this.connection.live)
      for (const followed of this.spec.follows) {
        const based = Deferred.makeUnsafe<void>();

        this.based.push(based);
        this.connection.fork(this.follow(followed, based), this.scope);
      }

    this.connection.fork(this.work(), this.scope);

    return this.stop;
  };

  /**
   * Follows one served view or stream: its first value is the baseline, and every different value
   * after it (also the first one after a reconnect) asks the query again. A transport failure is
   * retried on the client's schedule; a failure for good is reported, and the rows stay.
   */
  private follow(
    followed: { readonly name: string; readonly key: string },
    based: Deferred.Deferred<void>,
  ) {
    const name = `${this.name} follows ${followed.name}`;
    const state = { ...followed, shown: Option.none<string>() };

    this.connection.followed.set(based, state);

    const seen = (value: unknown) =>
      Effect.sync(() => {
        const next = JSON.stringify(value) ?? "";

        if (Option.isSome(state.shown) && state.shown.value !== next) this.schedule();

        state.shown = Option.some(next);
        Deferred.doneUnsafe(based, Effect.void);
        this.healthy();
      });

    return Effect.gen({ self: this }, function* () {
      let step = yield* Schedule.toStep(this.connection.retry);

      while (true) {
        const result = yield* Effect.result(
          read(name, Stream.runForEach(this.connection.watch(followed.name, followed.key), seen)),
        );

        // The first ask must not wait on a read that cannot connect.
        Deferred.doneUnsafe(based, Effect.void);

        const now = yield* Clock.currentTimeMillis;

        if (result._tag === "Success") {
          step = yield* Schedule.toStep(this.connection.retry);
          yield* Effect.sleep(this.connection.reloadDelay).pipe(
            Effect.provideService(waitKind, "retry"),
          );

          continue;
        }

        const error = result.failure;

        this.interrupted(error);

        const waited = yield* Effect.exit(
          Pull.catchDone(step(now, error), () => Effect.fail(error)),
        );

        if (Exit.isFailure(waited)) return;

        yield* Effect.sleep(waited.value[1]).pipe(Effect.provideService(waitKind, "retry"));
      }
    }).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;

        return Effect.sync(() => this.interrupted(failureOf(name, cause)));
      }),
      Effect.ensuring(Effect.sync(() => this.connection.followed.delete(based))),
    );
  }

  private stop = () => {
    if (this.stopping) return this.stopping;

    this.stopping = Promise.resolve()
      .then(() => Effect.runPromise(Scope.close(this.scope, Exit.void)))
      .finally(() => feedClosed);
    this.release();
    const feedClosed = this.feed?.release(this);

    for (const answered of this.answers.splice(0)) answered();

    return this.stopping;
  };

  /**
   * Patch ready rows immediately and record the entries for the next answer. An entry for a held
   * row is older than the row unless its command is the one that confirmed it, which ends the hold.
   */
  receive = (entries: ReadonlyArray<Delivered>) => {
    // Rows a hold showed until these entries: shown, though perhaps not in the synced rows.
    const ended = new Set<string>();
    const delivered = entries.filter(({ commandId, change }) => {
      const key = this.changed(change);
      const hold = this.held.get(key);

      if (!hold) return true;

      if (hold.entry.commandId !== commandId && !hold.awaiting) {
        hold.dropped = true;

        return false;
      }

      this.held.delete(key);
      ended.add(key);

      return true;
    });

    if (this.stopping || delivered.length === 0) return;

    if (this.byQuery) {
      this.triggers.push(...delivered);
      this.deliveries += delivered.length;
      this.corrections = 0;
      this.request("feed");
    } else this.buffer?.push(...delivered);

    if (!this.ready) return;

    const own = delivered.filter(({ commandId }) => this.connection.sent.has(commandId));
    const shown = new Set(
      own
        .map(({ change }) => this.changed(change))
        .filter((key) => ended.has(key) || this.synced.has(key)),
    );

    this.patch(delivered);

    // This client's own changes to rows it shows stay over answers that do not hold them yet.
    for (const entry of own) {
      const key = this.changed(entry.change);

      if (shown.has(key) || this.synced.has(key)) this.await(entry);
    }
  };

  /**
   * Keeps an own change the feed delivered over every answer until one holds it, or six settle
   * timeouts passed; then the answer shows.
   */
  private await(entry: Delivered) {
    const key = this.changed(entry.change);
    const hold = { entry, dropped: false, awaiting: true, delivered: true };

    this.held.set(key, hold);
    this.connection.fork(
      Effect.sleep(this.connection.settleTimeout * 6).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (this.held.get(key) !== hold) return;

            this.held.delete(key);
            this.schedule();
          }),
        ),
        Effect.provideService(waitKind, "settle"),
      ),
      this.scope,
    );
  }

  /** The key of the row a change touches. */
  private changed(change: Rows.Change<Row>) {
    if (Rows.isRemoved(change)) return change.key;

    return this.keyOf(change.row);
  }

  /**
   * Shows the changes a command's reply confirmed and holds them: answers show them, and entries
   * of other commands for the same rows are dropped, until the feed delivers the command or the
   * settle timeout passes. A hold that expires after dropping an entry reloads the subset.
   */
  confirm = (changes: ReadonlyArray<Rows.Change<Row>>, commandId: string) => {
    if (this.stopping || !this.ready || changes.length === 0) return;

    const holds = this.hold(changes, commandId, Effect.sleep(this.connection.settleTimeout));

    this.patch(holds.map(({ hold }) => hold.entry));
  };

  /**
   * Shows the rows a call left as it committed (`settle: "commit"`) and holds them, as `confirm`
   * does, until `released`: the feed confirmed the call or the settle timeout passed. A released
   * hold the feed did not end asks the query again, whose answer then holds the change. Rows
   * `restored` after a reload show only where the answer does not hold them yet.
   */
  keep = (kept: Kept, commandId: string, released: Effect.Effect<void>, restored = false) => {
    if (this.stopping || !this.ready) return;

    // Only an answer that waits for this client's writes can tell a lagging read model from a
    // deleted row, so restored rows show only in subsets whose query waits.
    if (restored && !this.waits) return;

    const fresh = kept.changes.filter((change) => {
      const key = this.changed(change);

      if (restored && this.synced.has(key)) return false;

      return this.held.get(key)?.entry.commandId !== commandId;
    });

    if (fresh.length === 0) return;

    const holds = this.hold(fresh, commandId, released, kept.created, restored);

    this.patch(
      holds.map(({ hold }) => hold.entry),
      (key) => kept.created.has(key) || this.collection.has(key),
    );
  };

  /**
   * Whether this subset, before its first answer, can show a committed call's created rows in its
   * place: its rule places them, and its query failed (its read model has not caught up yet).
   */
  private adopt() {
    if (this.ready || this.byQuery) return false;

    const adopted = [...this.connection.committed].flatMap(([commandId, call]) => {
      if (call.entity !== this.entity.entityName || (call.restored && !this.waits)) return [];

      const changes = call.kept.changes.filter(
        (change) =>
          !Rows.isRemoved(change) &&
          call.kept.created.has(this.keyOf(change.row)) &&
          Option.getOrElse(this.member(change.row), () => false),
      );

      if (changes.length === 0) return [];

      return [{ commandId, changes, call }];
    });

    if (adopted.length === 0) return false;

    for (const { commandId, changes, call } of adopted)
      this.hold(changes, commandId, call.released, call.kept.created, call.restored);

    this.write(new Map());

    return true;
  }

  /**
   * Holds changes for `commandId` until `until` completes; returns the holds it made. With
   * `created` (a committed call's rows), a released hold asks the query again, and a created row
   * stays held until an answer or an entry holds it, or six settle timeouts passed.
   */
  private hold(
    changes: ReadonlyArray<Rows.Change<Row>>,
    commandId: string,
    until: Effect.Effect<void>,
    created?: ReadonlySet<string>,
    restored = false,
  ) {
    const holds = changes.map((change) => ({
      key: this.changed(change),
      hold: { entry: { seq: 0, commandId, change }, dropped: false, awaiting: false, restored },
    }));

    for (const { key, hold } of holds) this.held.set(key, hold);

    const current = () => holds.filter(({ key, hold }) => this.held.get(key) === hold);

    const released = Effect.sync(() => {
      const expired = current();

      for (const { key, hold } of expired) {
        if (created?.has(key)) hold.awaiting = true;
        else this.held.delete(key);
      }

      if (expired.some(({ hold }) => hold.dropped) || (created && expired.length > 0))
        this.schedule();
    });

    const abandoned = Effect.sleep(this.connection.settleTimeout * 5).pipe(
      Effect.andThen(
        Effect.sync(() => {
          const left = current();

          for (const { key } of left) this.held.delete(key);

          if (left.length > 0) this.schedule();
        }),
      ),
    );

    this.connection.fork(
      until.pipe(
        Effect.andThen(released),
        Effect.andThen(created ? abandoned : Effect.void),
        Effect.provideService(waitKind, "settle"),
      ),
      this.scope,
    );

    return holds;
  }

  /** Applies changes to the shown rows in one sync transaction. */
  private patch(
    changes: ReadonlyArray<Delivered>,
    visible: (key: string) => boolean = (key) => this.collection.has(key),
  ) {
    const writes = apply(this.synced, changes, this, visible);

    if (writes.length === 0) return;

    this.params.begin();
    for (const write of writes) this.params.write(write);
    void this.params.commit();
  }

  interrupted = (error: TaggedFailure | Defect) => {
    if (this.ready) this.params.reportError(error);
  };

  healthy = () => {
    if (this.ready) this.params.reportHealthy();
  };

  stopped = (error: TaggedFailure | Defect) => {
    if (this.stopping) return;

    void this.stop();
    this.params.fail(error);
  };

  /** Asks the query again; resolves once its answer is written, or once the subset stopped. */
  refresh = () =>
    new Promise<void>((resolve) => {
      if (this.stopping) return resolve();

      this.answers.push(resolve);
      this.schedule();
    });

  schedule = () => {
    if (this.stopping) return;

    this.triggers = [];
    this.corrections = 0;
    this.request("reload");
  };

  private request(reason: Reason, delay = this.connection.reloadDelay) {
    if (this.pending) {
      if (this.pending.reason === "correction" && reason !== "correction") {
        const request = this.pending;

        request.reason = reason;
        request.timer?.interruptUnsafe();
        this.arm(request, delay);
      } else if (reason === "reload") this.pending.reason = reason;

      return;
    }

    const request: Request = { reason, elapsed: Deferred.makeUnsafe() };

    this.pending = request;
    this.arm(request, delay);
    Deferred.doneUnsafe(this.queued, Effect.succeed(request));
  }

  private arm(request: Request, delay: number) {
    request.timer = this.connection.fork(
      Effect.sleep(delay).pipe(
        Effect.andThen(Deferred.succeed(request.elapsed, undefined)),
        Effect.asVoid,
        Effect.provideService(waitKind, "reload"),
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.void;

          return Effect.sync(() => this.stopped(failureOf(this.name, cause)));
        }),
      ),
      this.scope,
    );
  }

  private clearRequest() {
    const request = this.pending;

    this.pending = undefined;
    this.queued = Deferred.makeUnsafe();

    request?.timer?.interruptUnsafe();

    return request?.reason;
  }

  private next = Effect.suspend(() =>
    Deferred.await(this.queued).pipe(Effect.flatMap(({ elapsed }) => Deferred.await(elapsed))),
  );

  private get name() {
    return `${this.entity.entityName}/${this.spec.query.queryName}`;
  }

  private work() {
    const name = this.name;

    return Effect.gen({ self: this }, function* () {
      yield* Effect.yieldNow;
      // Followed reads show their value first: an answer is then never older than its baseline.
      yield* Effect.forEach(this.based, (based) => Deferred.await(based), { discard: true });

      let reason: Reason | undefined;
      while (true) {
        yield* this.load(name, reason);
        yield* this.next;
        reason = this.clearRequest();
        yield* Effect.yieldNow;
      }
    }).pipe(
      Effect.catchCause((cause) => {
        if (this.stopping && Cause.hasInterruptsOnly(cause)) return Effect.void;

        return Effect.sync(() => this.stopped(failureOf(name, cause)));
      }),
    );
  }

  private load(name: string, reason: Reason | undefined) {
    return Effect.gen({ self: this }, function* () {
      let step = yield* Schedule.toStep(this.connection.retry);
      const first = !this.ready;

      while (true) {
        const changes: Array<Delivered> = [];

        if (!this.byQuery) this.buffer = changes;

        const result = yield* Effect.result(
          read(name, this.fetch(reason)).pipe(
            Effect.tap((answer) => Effect.sync(() => this.accept(answer, changes))),
            Effect.ensuring(
              Effect.sync(() => {
                this.buffer = undefined;
              }),
            ),
          ),
        );

        if (result._tag === "Success") {
          // The first answer did not wait for this client's writes: ask again, waiting for them.
          if (first && this.connection.waits(this.spec.query)) this.schedule();

          return;
        }

        // A committed call's rows show in place of an answer the read model cannot give yet.
        if (this.adopt()) return;

        reason = undefined;
        const error = result.failure;

        // The read models have not applied this client's writes in time: no error, the rows stay
        // (held), and the query asks again after a settle timeout or the next request.
        if (Predicate.isTagged(error, "ConsistencyTimeout")) {
          const requested = yield* Effect.raceFirst(
            Effect.as(this.next, true),
            Effect.as(
              Effect.sleep(this.connection.settleTimeout).pipe(
                Effect.provideService(waitKind, "settle"),
              ),
              false,
            ),
          );

          if (requested) reason = this.clearRequest();

          continue;
        }

        const now = yield* Clock.currentTimeMillis;
        const [, duration] = yield* Pull.catchDone(step(now, error), () => Effect.fail(error));

        if (this.ready) {
          this.reported.push(error);
          this.params.reportError(error);
        }

        const requested = yield* Effect.raceFirst(
          Effect.as(this.next, true),
          Effect.as(Effect.sleep(duration), false),
        );

        if (requested) {
          reason = this.clearRequest();
          step = yield* Schedule.toStep(this.connection.retry);
        }
      }
    });
  }

  private fetch(reason: Reason | undefined) {
    return Effect.gen({ self: this }, function* () {
      const { entity, query, input, page } = this.spec;
      let cursor = 0;

      if (this.feed) cursor = cursorOf(yield* this.connection.peek(entity.feed.streamName));

      // A request whose debounce expired during the cursor read can use this query.
      if (this.byQuery) {
        if (this.pending && Deferred.isDoneUnsafe(this.pending.elapsed)) {
          const queued = this.clearRequest();

          if (queued === "reload" || reason !== "reload") reason = queued;
        }

        if (reason === "reload") this.triggers = [];
      }

      const deliveries = this.deliveries;
      const waited = this.ready && this.connection.waits(query);
      // A subset's first answer does not wait for this client's writes: it shows at once, over
      // which held and kept rows show, and a waiting ask follows (see `load`).
      const result = yield* this.connection.ask(query, input, page, this.ready);

      if (this.feed) yield* this.feed.ready;

      return { cursor, result, deliveries, waited };
    });
  }

  private accept(
    {
      cursor,
      result,
      deliveries,
      waited,
    }: {
      readonly cursor: number;
      readonly result: Answer | null;
      readonly deliveries: number;
      /** Whether the server answered only once its read models held this client's writes. */
      readonly waited: boolean;
    },
    changes: ReadonlyArray<Delivered>,
  ) {
    if (this.stopping) return;

    const overtaken = deliveries !== this.deliveries;

    if (this.byQuery && this.ready && overtaken && this.discarded < 2) {
      this.discarded += 1;

      return;
    }

    this.discarded = 0;
    const rows = new Map(
      rowsOf(this.spec.query, result, this.spec.select).map((row) => [this.keyOf(row), row]),
    );

    // What the read model answered, before the feed's changes are laid over it.
    const answer = new Map(rows);

    if (!this.byQuery) {
      settle(
        rows,
        changes.filter(({ seq }) => seq > cursor),
        this,
      );
      this.write(rows, answer, false, waited);
      return;
    }

    const patched = rebase(rows, this.triggers, this, (key) => this.collection.has(key));
    if (patched && this.corrections < 3 && !this.pending) {
      this.corrections += 1;
      this.request("correction", Math.max(1, this.connection.reloadDelay) * 2 ** this.corrections);
    } else if (this.corrections === 3 || (!patched && !overtaken)) {
      this.triggers = [];
      this.corrections = 0;
      this.write(rows, answer, true, waited);
      return;
    }

    this.write(patched ?? rows, answer, false, waited);
  }

  /**
   * Replaces the synced rows with a fresh answer, over which held rows show, in one sync
   * transaction. `answer` is what the read model answered; `final`, that no correction follows;
   * `waited`, that the read model held this client's writes when it answered.
   */
  private write(
    rows: Map<string, Row>,
    answer: ReadonlyMap<string, Row> = rows,
    final = false,
    waited = false,
  ) {
    const { begin, write, commit, markReady, reportHealthy } = this.params;

    // A created row the answer holds is the server's now, as is an own change it holds as the feed did.
    for (const [key, hold] of this.held) {
      if (!hold.awaiting) continue;

      if (!hold.delivered) {
        if (answer.has(key) || (hold.restored && waited)) this.held.delete(key);

        continue;
      }

      const change = hold.entry.change;

      if (Rows.isRemoved(change)) {
        if (!answer.has(key)) this.held.delete(key);
      } else if (Equal.equals(answer.get(key), change.row)) this.held.delete(key);
      // A query-decided answer without the row: it moved out, or the read model lags. The
      // answer wins once the corrections end, as it does for every change.
      else if (final && this.byQuery && !answer.has(key)) this.held.delete(key);
    }

    apply(
      rows,
      [...this.held.values()].map(({ entry }) => entry),
      this,
      (key) => this.collection.has(key),
    );

    begin({ snapshot: true });

    for (const value of rows.values()) write({ type: "insert", value });

    void commit();
    this.synced = rows;

    for (const answered of this.answers.splice(0)) answered();

    if (!this.ready) {
      this.ready = true;
      markReady();

      // Unsettled calls, and calls restored from a durable queue, show on the rows that just loaded.
      this.connection.arrived(this);

      return;
    }

    for (const error of this.reported.splice(0)) reportHealthy(error);
  }
}
