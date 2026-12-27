// JournalEntry to the unified journal entry, and a new unified journal entry to a JournalEntry.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry
// A journal entry cannot be voided, only deleted, and has no draft, so every one read is posted.
// A description line posts nothing and is left out. A line for an employee posts to its account,
// and is read without a contact, since an employee is not a contact. A unified tax rate is a tax code
// (see ./tax), so a line's TaxCodeRef is its tax rate; the page says lines carry one only outside
// the US and Canada. Amount is without the tax, which is in TaxAmount, also for an entry sent as tax
// inclusive (UK sandbox company, 2026-12-23).

import {
  fromMinorUnits,
  JournalEntry as UnifiedJournalEntry,
  JournalLine,
} from '@billfold/server';
import type {
  JournalEntryCreate,
  JournalEntryUpdate,
  JournalLineWrite,
  Side,
  TrackingRef,
} from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { Result } from '@billfold/server/connector';
import type { JournalEntry, Line } from '../vendor/journal';
import type { Body } from '../writes';
import { decimal, idParts, NOT_OURS, present } from './common';
import type { Issue } from './common';
import { KINDS } from './tracking';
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
  const tax = money(detail?.TaxAmount ?? 0);
  if (detail === undefined || tax === undefined) {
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
      taxAmount: tax === 0 ? undefined : tax,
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

interface Built {
  readonly body: Body;
  readonly issues: readonly Issue[];
}

const ONE_EACH = 'A line takes at most one option of each category.';

const POSTING: Readonly<Record<Side, string>> = {
  debit: 'Debit',
  credit: 'Credit',
};
const ENTITY = { customer: 'Customer', vendor: 'Vendor' } as const;
const REFS = { class: 'ClassRef', department: 'DepartmentRef' } as const;

/** The customer or vendor of a line. */
function entityTo(contactId: string | undefined, path: string): Built {
  if (contactId === undefined) {
    return { body: {}, issues: [] };
  }
  const parts = idParts(contactId, ['customer', 'vendor']);
  return parts === undefined
    ? { body: {}, issues: [{ path, message: NOT_OURS }] }
    : {
        body: {
          Entity: {
            Type: ENTITY[parts.prefix],
            EntityRef: { value: parts.id },
          },
        },
        issues: [],
      };
}

/** The class and department of a line: at most one option of each. */
function trackingTo(tracking: readonly TrackingRef[], path: string): Built {
  const placed = tracking.map(({ categoryId, optionId }, index) => {
    const parts = idParts(optionId, KINDS);
    const at = `${path}.${String(index)}`;
    if (parts === undefined || parts.prefix !== categoryId) {
      return { issue: { path: `${at}.optionId`, message: NOT_OURS } };
    }
    const first = tracking.findIndex(one => one.categoryId === categoryId);
    return first === index
      ? { entry: [REFS[parts.prefix], { value: parts.id }] as const }
      : { issue: { path: `${at}.categoryId`, message: ONE_EACH } };
  });
  return {
    body: Object.fromEntries(
      placed.flatMap(one => (one.entry === undefined ? [] : [one.entry])),
    ),
    issues: placed.flatMap(one => (one.issue === undefined ? [] : [one.issue])),
  };
}

function lineTo(line: JournalLineWrite, index: number, amount: string): Built {
  const path = `lines.${String(index)}`;
  const entity = entityTo(line.contactId, `${path}.contactId`);
  const tracking = trackingTo(line.tracking, `${path}.tracking`);
  return {
    body: {
      Amount: Number(amount),
      ...(line.description === undefined
        ? {}
        : { Description: line.description }),
      DetailType: 'JournalEntryLineDetail',
      JournalEntryLineDetail: {
        PostingType: POSTING[line.side],
        AccountRef: { value: line.accountId },
        ...entity.body,
        ...tracking.body,
      },
    },
    issues: [...entity.issues, ...tracking.issues],
  };
}

/** Each line, or the refusal of the first whose amount the currency cannot show. */
function linesTo(input: JournalEntryCreate): Result<readonly Built[]> {
  const built: Built[] = [];
  for (const [index, line] of input.lines.entries()) {
    const amount = fromMinorUnits(line.amount, input.currency);
    if (!amount.ok) {
      return amount;
    }
    built.push(lineTo(line, index, amount.value));
  }
  return ok(built);
}

/** The fields of the entry itself that are given. */
export const journalHead = ({
  number,
  date,
  exchangeRate,
  memo,
}: JournalEntryUpdate): Body => ({
  ...(number === undefined ? {} : { DocNumber: number }),
  ...(date === undefined ? {} : { TxnDate: date }),
  ...(exchangeRate === undefined ? {} : { ExchangeRate: Number(exchangeRate) }),
  ...(memo === undefined ? {} : { PrivateNote: memo }),
});

/**
 * The JournalEntry to create. Every entry QuickBooks keeps is posted, so core has already refused
 * a draft, and a tax rate on a line, which the capabilities list as not writable.
 */
export function journalEntryBody(input: JournalEntryCreate): Result<Body> {
  const lines = linesTo(input);
  if (!lines.ok) {
    return lines;
  }
  const issues = lines.value.flatMap(line => line.issues);
  if (issues.length > 0) {
    return err(createError('validation_failed', { issues }));
  }
  return ok({
    ...journalHead(input),
    CurrencyRef: { value: input.currency },
    Line: lines.value.map(line => line.body),
  });
}
