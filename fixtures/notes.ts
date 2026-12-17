import * as LowAlch from "@lowalch/tanstack-db";
import {
  BookRows,
  Books,
  CreateBook,
  CreateNote,
  DeleteNote,
  DiscardNote,
  DraftNote,
  MoveNote,
  NoteById,
  NoteRows,
  Notes,
  NotesByBook,
  NotesByCursor,
  NotesByTitle,
  NoteStats,
  NoteTitleRows,
  NoteTitles,
  PinNote,
  RenameBook,
  RenameNote,
  RequestNote,
  RetitleNote,
  TouchNote,
  WaitingNotes,
} from "./notebook";

/**
 * The module-level declarations every test reads and writes through. Every command is called with
 * its input only, which names the note it addresses (a create may leave its `NoteId` out).
 */
export const notes = LowAlch.collection(NoteRows, {
  queries: {
    list: LowAlch.read(Notes).all(),
    get: LowAlch.read(NoteById).one((row, input) => row.NoteId === input.NoteId),
    byBook: LowAlch.read(NotesByBook).where((row, input) => row.BookId === input.BookId),
    cursor: NotesByCursor,
    page: LowAlch.read(NotesByTitle).rows((answer) => answer.Items),
    waiting: LowAlch.read(WaitingNotes).rows((answer) => answer.Items),
  },
  commands: {
    // The key is the input's `NoteId`, else a fresh client-generated id sent as its `NoteId`.
    create: LowAlch.inserts(CreateNote, {
      row: (input, key) => ({
        NoteId: key,
        account: input.account,
        BookId: input.BookId,
        title: input.title,
        pinned: false,
      }),
    }),
    // A declared key: the caller knows the new note's key from its input.
    file: LowAlch.inserts(CreateNote, {
      key: (input) => `${input.BookId}:${input.title}`,
      row: (input, key) => ({
        NoteId: key,
        account: input.account,
        BookId: input.BookId,
        title: input.title,
        pinned: false,
      }),
    }),
    rename: LowAlch.updates(RenameNote),
    // A create under a provisional key: the server names the note (`requestedNoteId`).
    request: LowAlch.inserts(RequestNote, {
      key: (input) => `pending:${input.RequestId}`,
      row: (input, key) => ({
        NoteId: key,
        account: input.account,
        BookId: input.BookId,
        title: input.title,
        pinned: false,
      }),
    }),
    // Settle at the reply, which carries the command's events.
    draft: LowAlch.inserts(DraftNote, {
      row: (input, key) => ({
        NoteId: key,
        account: input.account,
        BookId: input.BookId,
        title: input.title,
        pinned: false,
      }),
    }),
    retitle: LowAlch.updates(RetitleNote),
    discard: LowAlch.deletes(DiscardNote),
    move: LowAlch.updates(MoveNote),
    pin: LowAlch.edits(PinNote, {
      change: (draft, input) => {
        draft.pinned = input.pinned;
      },
    }),
    remove: LowAlch.deletes(DeleteNote),
    touch: TouchNote,
  },
});

/** The second entity on the feed. */
export const books = LowAlch.collection(BookRows, {
  queries: { list: LowAlch.read(Books).all() },
  commands: {
    create: LowAlch.inserts(CreateBook, {
      row: (input, key) => ({ BookId: key, account: input.account, name: input.name }),
    }),
    rename: LowAlch.updates(RenameBook),
    // A note command on the book entity, which does not map the note aggregate: its reply's
    // events cannot rebuild a book row, so it settles through the feed.
    retitleNote: LowAlch.sends(RetitleNote, { key: (input) => input.NoteId }),
  },
});

/** The third entity on the feed: note titles, mapped from the note aggregate too. */
export const noteTitles = LowAlch.collection(NoteTitleRows, {
  queries: { list: LowAlch.read(NoteTitles).all() },
});

/** Not an entity: one row per input, no feed. */
export const stats = LowAlch.query(NoteStats);

/** A command with no rows to edit: its input names the note. */
export const touch = LowAlch.command(TouchNote);
