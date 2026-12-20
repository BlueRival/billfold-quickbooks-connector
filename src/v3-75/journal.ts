// Reads journal entries.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry

import type { HandlerOf } from 'billfold/connector';
import type { Settings } from '../options';
import { journalEntryFrom } from './map/journal';
import { listOf, readOne } from './reads';
import {
  JournalEntryQueryResponse,
  JournalEntryResponse,
} from './vendor/journal';

export function journalEntriesOf(
  settings: Settings,
): HandlerOf<'journal_entry'> {
  return {
    list: listOf(settings, [
      {
        name: 'JournalEntry',
        active: false,
        schema: JournalEntryQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.JournalEntry.map(journalEntryFrom),
        ),
      },
    ]),
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `journalentry/${encodeURIComponent(id)}`,
        operation: 'journalentry.get',
        schema: JournalEntryResponse.transform(({ JournalEntry }) =>
          journalEntryFrom(JournalEntry),
        ),
      }),
  };
}
