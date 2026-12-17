import { Exit, Option, Schema } from "effect";
import * as Rows from "./rows";
import type { Kept } from "./subset";
import { keyOf, type Row } from "./values";

/** Where a client keeps its recent writes across a reload: `sessionStorage`, or a store like it. */
export type RecentStorage = Pick<Storage, "getItem" | "setItem">;

const Commit = Schema.Struct({
  stream: Schema.String,
  version: Schema.Number,
  sig: Schema.optional(Schema.String),
  until: Schema.Number,
});

const Sent = Schema.Struct({ commandId: Schema.String, until: Schema.Number });

const Created = Schema.Struct({
  commandId: Schema.String,
  entity: Schema.String,
  key: Schema.String,
  /** The row as its entity's row schema encodes it to JSON. */
  row: Schema.Unknown,
  until: Schema.Number,
});

const Stored = Schema.fromJsonString(
  Schema.Struct({
    written: Schema.Array(Commit),
    sent: Schema.Array(Sent),
    created: Schema.Array(Created),
  }),
);

type Stored = typeof Stored.Type;

const nothing: Stored = { written: [], sent: [], created: [] };

/** The JSON codec of an entity's rows. */
const codecOf = (entity: Rows.Any) =>
  // SAFETY: a row schema is a plain codec: decoding and encoding it need no services.
  Schema.toCodecJson(entity.rows.row as Schema.Codec<Row, unknown>);

/**
 * What a client remembers of its own writes for six settle timeouts after each commit, so a reload
 * keeps them (`Settings.recent`): the commits its queries wait for, the commands whose feed entries
 * are its own, and the rows its creates left. Each is dropped once its time (`until`) passed.
 */
export class Recent {
  private stored: Stored;
  private readonly name: string;

  constructor(
    private readonly storage: Option.Option<RecentStorage>,
    scope: string,
    now: number,
  ) {
    this.name = `lowalch-recent:${scope}`;
    const read = Option.flatMap(storage, (store) => Option.fromNullishOr(store.getItem(this.name)));
    const decoded = Option.flatMap(read, (text) =>
      Exit.getSuccess(Schema.decodeUnknownExit(Stored)(text)),
    );
    const found = Option.getOrElse(decoded, () => nothing);

    this.stored = {
      written: found.written.filter((each) => each.until > now),
      sent: found.sent.filter((each) => each.until > now),
      created: found.created.filter((each) => each.until > now),
    };
  }

  get written() {
    return this.stored.written;
  }

  get sent() {
    return this.stored.sent;
  }

  /** The rows of `entity` this client created, decoded; rows its schema no longer reads are left out. */
  created = (entity: Rows.Any) => {
    const decode = Schema.decodeUnknownExit(codecOf(entity));

    return this.stored.created.flatMap((each) => {
      if (each.entity !== entity.entityName) return [];

      const row = decode(each.row);

      if (Exit.isFailure(row)) return [];

      return [{ ...each, row: row.value }];
    });
  };

  wrote = (commit: typeof Commit.Type) =>
    this.save({
      ...this.stored,
      written: [...this.stored.written.filter((each) => each.stream !== commit.stream), commit],
    });

  sending = (commandId: string, until: number) =>
    this.save({ ...this.stored, sent: [...this.stored.sent, { commandId, until }] });

  /**
   * Records the rows a committed call left: the rows it created, and later changes of a row this
   * client created (an edit replaces it, a removal drops it).
   */
  kept = (entity: Rows.Any, commandId: string, kept: Kept, until: number) => {
    const encode = Schema.encodeUnknownExit(codecOf(entity));
    const ours = (key: string) => (each: typeof Created.Type) =>
      each.entity === entity.entityName && each.key === key;
    let rows = this.stored.created;

    for (const change of kept.changes) {
      const key = Rows.isRemoved(change) ? change.key : keyOf(entity.rows.key, change.row);
      const prior = rows.find(ours(key));

      if (!kept.created.has(key) && !prior) continue;

      rows = rows.filter((each) => !ours(key)(each));

      if (Rows.isRemoved(change)) continue;

      const encoded = encode(change.row);

      if (Exit.isFailure(encoded)) continue;

      rows = [
        ...rows,
        {
          commandId: prior?.commandId ?? commandId,
          entity: entity.entityName,
          key,
          row: encoded.value,
          until: prior?.until ?? until,
        },
      ];
    }

    this.save({ ...this.stored, created: rows });
  };

  /** Drops what passed its time. */
  expire = (now: number) =>
    this.save({
      written: this.stored.written.filter((each) => each.until > now),
      sent: this.stored.sent.filter((each) => each.until > now),
      created: this.stored.created.filter((each) => each.until > now),
    });

  private save(next: Stored) {
    this.stored = next;

    Option.map(this.storage, (store) => {
      // A full or refused store keeps nothing across a reload; this client still has it in memory.
      try {
        store.setItem(this.name, Schema.encodeSync(Stored)(next));
      } catch {
        return;
      }
    });
  }
}
