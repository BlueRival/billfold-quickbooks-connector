// JournalEntry to the unified journal entry.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry
// A journal entry cannot be voided, only deleted, and has no draft, so every one read is posted.
// A description line posts nothing and is left out. A line for an employee posts to its account,
// and is read without a contact, since an employee is not a contact. A unified tax rate is a tax code
// (see ./tax), so a line's TaxCodeRef is its tax rate; the page says lines carry one only outside
// the US and Canada.

import { JournalEntry as UnifiedJournalEntry, JournalLine } from 'billfold';
import type { Side } from 'billfold';
import type { JournalEntry, Line } from '../vendor/journal';
import { decimal, present } from './common';
import { customer, moneyIn, recordOf, trackingOf, vendor } from './txn';
import type { Money } from './txn';

const SIDES: Readonly<Partial<Record<string, Side>>> = {
  Debit: 'debit',
  Credit: 'credit',
};

type Entity = NonNullable<
  NonNullable<Line['JournalEntryLineDetail']>['Entity']
>;

function contactOf(entity: Entity | undefined): string | undefined {
  if (entity === undefined || entity.Type === 'Employee') {
    return undefined;
  }
  return entity.Type === 'Customer'
    ? customer(entity.EntityRef)
    : vendor(entity.EntityRef);
}

function lineFrom(line: Line, money: Money): JournalLine | undefined {
  const detail = line.JournalEntryLineDetail;
  if (detail === undefined) {
    return undefined;
  }
  return JournalLine.safeParse(
    present({
      id: line.Id,
      accountId: detail.AccountRef.value,
      side: SIDES[detail.PostingType],
      amount: money(line.Amount),
      description: line.Description,
      contactId: contactOf(detail.Entity),
      taxRateId: detail.TaxCodeRef?.value,
      tracking: [
        ...trackingOf('class', detail.ClassRef),
        ...trackingOf('department', detail.DepartmentRef),
      ],
    }),
  ).data;
}

/** The lines that post, or nothing when one cannot be read. */
function linesFrom(
  lines: readonly Line[],
  money: Money,
): readonly JournalLine[] | undefined {
  const read = lines
    .filter(line => line.DetailType !== 'DescriptionOnly')
    .map(line => lineFrom(line, money));
  const found = read.flatMap(line => (line === undefined ? [] : [line]));
  return found.length === read.length ? found : undefined;
}

/** The unified journal entry, or nothing when the record does not fit the unified model. */
export const journalEntryFrom = (
  txn: JournalEntry,
): UnifiedJournalEntry | undefined =>
  UnifiedJournalEntry.safeParse(
    present({
      ...recordOf(txn),
      status: 'posted',
      number: txn.DocNumber,
      date: txn.TxnDate,
      currency: txn.CurrencyRef.value,
      exchangeRate: decimal(txn.ExchangeRate),
      memo: txn.PrivateNote === '' ? undefined : txn.PrivateNote,
      lines: linesFrom(txn.Line, moneyIn(txn.CurrencyRef.value)),
    }),
  ).data;
