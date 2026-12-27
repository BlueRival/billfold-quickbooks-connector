// Reads, creates, changes and deletes journal entries.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry
// Sandbox companies in the US and the UK, 2026-12-26: a sparse update keeps what it does not name, and
// the lines it names replace all lines. The tax of a line is not written, so new lines would take it
// away, and an entry that has some keeps its lines.

import type { JournalEntry, JournalEntryUpdate } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { HandlerOf, Result } from '@billfold/server/connector';
import type { Settings } from '../options';
import { journalEntryBody, journalEntryFrom, journalHead } from './map/journal';
import { NOT_TAXABLE } from './map/tax';
import { deletedOf } from './deleted';
import { getOf, listOf, readOne } from './reads';
import { changeOne, createOne, deleteOne } from './writes';
import type { Body, Changeable } from './writes';
import {
  JournalEntryQueryResponse,
  JournalEntryResponse,
} from './vendor/journal';

const SAVED = JournalEntryResponse.transform(({ JournalEntry }) =>
  journalEntryFrom(JournalEntry),
);

// A refusal names the field it is about by its QuickBooks name.
const FIELDS: ReadonlyMap<string, string> = new Map([
  ['DocNumber', 'number'],
  ['TxnDate', 'date'],
  ['PrivateNote', 'memo'],
  ['CurrencyRef', 'currency'],
]);

const ENTITIES = [
  {
    name: 'JournalEntry',
    active: false,
    schema: JournalEntryQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.JournalEntry.map(journalEntryFrom),
    ),
  },
];

const TAXED = 'The lines of an entry with tax cannot be replaced here.';

/** The fields of a sparse update of an entry. */
function changedBody(
  changes: JournalEntryUpdate,
  { date, currency, lines }: JournalEntry,
): Result<Body> {
  if (changes.lines === undefined) {
    return ok(journalHead(changes));
  }
  if (lines.some(({ taxRateId = NOT_TAXABLE }) => taxRateId !== NOT_TAXABLE)) {
    const issues = [{ path: 'lines', message: TAXED }];
    return err(createError('rejected', { reason: 'other', issues }));
  }
  return journalEntryBody({
    date,
    ...changes,
    currency,
    lines: changes.lines,
    post: true,
  });
}

const changerOf =
  (
    target: Changeable<JournalEntry>,
  ): NonNullable<HandlerOf<'journal_entry'>['update']> =>
  async (ctx, ...[id, changes, options]) => {
    const current = await readOne(ctx, {
      settings: target.settings,
      path: `journalentry/${encodeURIComponent(id)}`,
      operation: 'journalentry.update',
      schema: SAVED,
    });
    if (!current.ok) {
      return current;
    }
    const body = changedBody(changes, current.value);
    const { expectedVersion = current.value.version } = options;
    return body.ok
      ? await changeOne(ctx, target, { id, expectedVersion, body: body.value })
      : body;
  };

export function journalEntriesOf(
  settings: Settings,
): HandlerOf<'journal_entry'> {
  const target = {
    settings,
    entity: 'journalentry',
    saved: SAVED,
    fields: FIELDS,
    version: JournalEntryResponse.transform(
      ({ JournalEntry }) => JournalEntry.SyncToken,
    ),
  };
  return {
    list: listOf(settings, ENTITIES),
    listDeleted: deletedOf(settings, 'JournalEntry'),
    get: getOf(target),
    create: async (ctx, input, options) => {
      const body = journalEntryBody(input);
      return body.ok
        ? await createOne(ctx, target, { body: body.value, ...options })
        : body;
    },
    update: changerOf(target),
    delete: async (ctx, id, options) =>
      await deleteOne(ctx, target, { id, ...options }),
  };
}
