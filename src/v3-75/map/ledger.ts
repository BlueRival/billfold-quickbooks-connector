// Maps the rows of the General Ledger report to ledger lines.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/generalledger
// (the columns parameter and its column keys) and settled in the sandbox on 2026-12-20:
// - each posting is a Data row inside the Section of its account, and sections of sub accounts sit
//   inside the section of their parent;
// - txn_type carries the id of the transaction, account_name the id of the account, and cust_name,
//   vend_name and name the id of the customer or vendor;
// - when a row names a customer and a vendor, name holds the one the transaction is with;
// - an amount can come without its leading zero, as ".00";
// - a row of an inventory adjustment can have neither a debit nor a credit: it posts nothing.
// The report has no id for a posting, so the id of a line is made from its transaction, account,
// side and amount, with a count that tells equal postings of one transaction apart.
// - klass_name and dept_name carry the id of the Class and the Department of a posting; the
//   report answers each only while the company tracks it (the page names them as the columns of
//   class and location tracking), and puts them where it chooses (sandbox, 2026-12-21).
// Not settled: the page lists no column names for a company with multicurrency, so every line is
// in the home currency.

import { CurrencyCode, LedgerLine, toMinorUnits } from '@billfold/server';
import type { z } from 'zod';
import type { LedgerSource, Side } from '@billfold/server';
import { columnKeys, dataRows } from '../vendor/report';
import type { Cell, Report, ReportRow } from '../vendor/report';
import { KINDS } from './tracking';
import type { Kind } from './tracking';

/** The columns asked for, by their keys. */
export const COLUMNS = [
  'tx_date',
  'txn_type',
  'cust_name',
  'vend_name',
  'name',
  'memo',
  'account_name',
  'debt_amt',
  'credit_amt',
] as const;

/** The column of each kind of tracking, asked for too; the report answers only those the company
 * tracks. */
const TRACKED: Readonly<Record<Kind, string>> = {
  class: 'klass_name',
  department: 'dept_name',
};

/** Every column asked for. */
export const REQUESTED: readonly string[] = [
  ...COLUMNS,
  ...KINDS.map(kind => TRACKED[kind]),
];

type Cells = (column: string) => Cell;

const SOURCES: Readonly<Partial<Record<string, LedgerSource>>> = {
  Invoice: 'invoice',
  'Credit Memo': 'credit_note',
  Payment: 'payment',
  Bill: 'bill',
  'Vendor Credit': 'vendor_credit',
  'Bill Payment (Check)': 'bill_payment',
  'Bill Payment (Credit Card)': 'bill_payment',
  'Journal Entry': 'journal_entry',
  Deposit: 'bank_transaction',
  Check: 'bank_transaction',
  Expense: 'bank_transaction',
  'Cash Expense': 'bank_transaction',
  'Credit Card Expense': 'bank_transaction',
  'Credit Card Credit': 'bank_transaction',
  Transfer: 'bank_transaction',
};

interface Posting {
  readonly side: Side;
  readonly amount: string;
}

/** A line before its count among equal postings is known. */
interface Draft {
  readonly key: string;
  readonly fields: Omit<z.input<typeof LedgerLine>, 'id'>;
}

const text = (cell: Cell): string => cell.value ?? '';
const idOf = (cell: Cell): string | undefined =>
  cell.id === '' ? undefined : cell.id;

const OTHER: Readonly<Record<Side, Side>> = {
  debit: 'credit',
  credit: 'debit',
};

/** The side and the amount, without a sign, or nothing when the row posts nothing. */
function postingOf(cells: Cells): Posting | undefined {
  const debit = text(cells('debt_amt'));
  const written = debit === '' ? text(cells('credit_amt')) : debit;
  if (written === '') {
    return undefined;
  }
  const side: Side = debit === '' ? 'credit' : 'debit';
  const negative = written.startsWith('-');
  const amount = (negative ? written.slice(1) : written).replace(/^\./, '0.');
  return { side: negative ? OTHER[side] : side, amount };
}

function contactOf(cells: Cells): string | undefined {
  const vendor = idOf(cells('vend_name'));
  const customer = idOf(cells('cust_name'));
  if (vendor !== undefined && vendor === idOf(cells('name'))) {
    return `vendor:${vendor}`;
  }
  if (customer !== undefined) {
    return `customer:${customer}`;
  }
  return vendor === undefined ? undefined : `vendor:${vendor}`;
}

function trackingOf(cells: Cells): z.input<typeof LedgerLine>['tracking'] {
  return KINDS.flatMap(kind => {
    const option = idOf(cells(TRACKED[kind]));
    return option === undefined
      ? []
      : [{ categoryId: kind, optionId: `${kind}:${option}` }];
  });
}

const slug = (type: string): string =>
  type
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** The line of one row, nothing when it posts nothing, or `invalid`. */
function draftOf(
  cells: Cells,
  currency: CurrencyCode,
): Draft | 'invalid' | undefined {
  const posting = postingOf(cells);
  const source = idOf(cells('txn_type'));
  const account = idOf(cells('account_name'));
  const amount =
    posting === undefined ? undefined : toMinorUnits(posting.amount, currency);
  if (posting === undefined || amount === undefined) {
    return undefined;
  }
  if (!amount.ok || source === undefined || account === undefined) {
    return 'invalid';
  }
  const type = text(cells('txn_type'));
  const memo = text(cells('memo'));
  const contactId = contactOf(cells);
  return {
    key: `${slug(type)}:${source}:${account}:${posting.side}:${String(amount.value)}`,
    fields: {
      sourceType: SOURCES[type] ?? 'other',
      sourceId: source,
      date: text(cells('tx_date')),
      accountId: account,
      side: posting.side,
      amount: amount.value,
      currency,
      homeAmount: amount.value,
      ...(memo === '' ? {} : { description: memo }),
      ...(contactId === undefined ? {} : { contactId }),
      tracking: trackingOf(cells),
    },
  };
}

/** Reads each column of a row by its key, from where the report put it. A row that ends early has
 * empty cells after its end. */
function cellsOf(row: ReportRow, keys: readonly string[]): Cells {
  return column => row.ColData[keys.indexOf(column)] ?? {};
}

/** The lines, each with its count among equal postings, or nothing when one fails the unified check. */
function numbered(drafts: readonly Draft[]): readonly LedgerLine[] | undefined {
  const counts = new Map<string, number>();
  const lines = drafts.map(({ key, fields }) => {
    const count = counts.get(key) ?? 0;
    counts.set(key, count + 1);
    return LedgerLine.safeParse({ ...fields, id: `${key}:${String(count)}` });
  });
  const parsed = lines.flatMap(line => (line.success ? [line.data] : []));
  return parsed.length === lines.length ? parsed : undefined;
}

/** The ledger lines of a report, or nothing when the report cannot be read in full. */
export function ledgerLinesOf(
  report: Report,
): readonly LedgerLine[] | undefined {
  const keys = columnKeys(report);
  const rows = dataRows(report);
  const currency = CurrencyCode.safeParse(report.Header.Currency);
  if (
    rows === undefined ||
    !currency.success ||
    !COLUMNS.every(column => keys.includes(column))
  ) {
    return undefined;
  }
  const drafts = rows.map(row => draftOf(cellsOf(row, keys), currency.data));
  const posted = drafts.flatMap(draft =>
    draft === undefined || draft === 'invalid' ? [] : [draft],
  );
  return drafts.includes('invalid') ? undefined : numbered(posted);
}
