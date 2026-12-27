// Reads, creates and deletes journal entries.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry

import type { HandlerOf } from '@billfold/server/connector';
import type { Settings } from '../options';
import { journalEntryBody, journalEntryFrom } from './map/journal';
import { deletedOf } from './deleted';
import { getOf, listOf } from './reads';
import { createOne, deleteOne } from './writes';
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
    delete: async (ctx, id) => await deleteOne(ctx, target, id),
  };
}
