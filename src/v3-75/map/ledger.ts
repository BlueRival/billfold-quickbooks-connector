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
// - a payment that links a credit to a charge has rows with no account and the amount .00: they
//   post nothing (sandbox, 2026-12-23).
// The report has no id for a posting, so the id of a line is made from its transaction, account,
// side and amount, with a count that tells equal postings of one transaction apart.
// - klass_name and dept_name carry the id of the Class and the Department of a posting; the
//   report answers each only while the company tracks it (the page names them as the columns of
//   class and location tracking), and puts them where it chooses (sandbox, 2026-12-21).
// - in a company with several currencies, debt_amt and credit_amt are in the currency of the
//   transaction, and the page does not name the columns with the home amounts: debt_home_amt and
//   credit_home_amt. A company with one currency leaves those and currency out, with no error
//   (sandbox companies in the UK, Canada and the US, 2026-12-23);
// - there, a line with a home amount only, such as an exchange gain, is empty in the first two and
//   can still name the currency of its transaction. A line of a stock adjustment can name none.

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

/** The columns of an amount: one for each side. */
type AmountColumns = Readonly<Record<Side, string>>;

/** The home currency amount in a company with one currency, or else the transaction's own. */
const OWN: AmountColumns = { debit: 'debt_amt', credit: 'credit_amt' };

/** The home currency amount in a company with several currencies, the only one that answers it. */
const HOME: AmountColumns = {
  debit: 'debt_home_amt',
  credit: 'credit_home_amt',
};

/** Every column asked for. */
export const REQUESTED: readonly string[] = [
  ...COLUMNS,
  HOME.debit,
  HOME.credit,
  'currency',
  ...KINDS.map(kind => TRACKED[kind]),
];

type Cells = (column: string) => Cell;

// The text of txn_type is the only sign of the kind of transaction, and it depends on the country.
// The names were read from the reports of sandbox companies in the US (2026-12-20), and in the UK and
// Canada (2026-12-23), with a transaction of each kind; those of the receipts and of credit
// card payments on 2026-12-28.
const SOURCES: Readonly<Partial<Record<string, LedgerSource>>> = {
  Invoice: 'invoice',
  'Credit Memo': 'credit_note',
  'Credit Note': 'credit_note',
  Payment: 'payment',
  Bill: 'bill',
  'Vendor Credit': 'vendor_credit',
  'Supplier Credit': 'vendor_credit',
  'Bill Payment (Check)': 'bill_payment',
  'Bill Payment (Cheque)': 'bill_payment',
  'Bill Payment (Credit Card)': 'bill_payment',
  'Journal Entry': 'journal_entry',
  Deposit: 'bank_transaction',
  Check: 'bank_transaction',
  Cheque: 'bank_transaction',
  'Cheque Expense': 'bank_transaction',
  Expense: 'bank_transaction',
  'Cash Expense': 'bank_transaction',
  'Credit Card Expense': 'bank_transaction',
  'Credit Card Credit': 'bank_transaction',
  Transfer: 'transfer',
  'Credit Card Payment': 'transfer',
  'Sales Receipt': 'bank_transaction',
  Refund: 'bank_transaction',
};

// The id of a bank transaction and of a transfer names its entity (see ./bank and ./transfer). Any other bank
// transaction is a purchase.
const ENTITIES: Readonly<Partial<Record<string, string>>> = {
  Deposit: 'deposit',
  Transfer: 'transfer',
  'Credit Card Payment': 'creditcardpayment',
  'Sales Receipt': 'salesreceipt',
  Refund: 'refundreceipt',
};

/** What a line comes from, as the unified id of that record. */
function sourceOf(
  type: string,
  id: string,
): Pick<z.input<typeof LedgerLine>, 'sourceType' | 'sourceId'> {
  const sourceType = SOURCES[type] ?? 'other';
  return {
    sourceType,
    sourceId:
      sourceType === 'bank_transaction' || sourceType === 'transfer'
        ? `${ENTITIES[type] ?? 'purchase'}:${id}`
        : id,
  };
}

/** How a report shows money: its home currency, and whether it has columns for home amounts. */
interface Money {
  readonly currency: CurrencyCode;
  readonly hasHome: boolean;
}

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

/** The side and the amount, without a sign, or nothing when the columns are empty. */
function postingOf(cells: Cells, columns: AmountColumns): Posting | undefined {
  const debit = text(cells(columns.debit));
  const written = debit === '' ? text(cells(columns.credit)) : debit;
  if (written === '') {
    return undefined;
  }
  const side: Side = debit === '' ? 'credit' : 'debit';
  const negative = written.startsWith('-');
  const amount = (negative ? written.slice(1) : written).replace(/^\./, '0.');
  return { side: negative ? OTHER[side] : side, amount };
}

/** The amounts of a line, as the unified line has them. */
type Amounts = Pick<
  z.input<typeof LedgerLine>,
  'side' | 'amount' | 'currency' | 'homeAmount'
>;

/** The amount of a line in the home currency only. */
function homeOnly(home: Posting, currency: CurrencyCode): Amounts | undefined {
  const { side } = home;
  const amount = toMinorUnits(home.amount, currency);
  return amount.ok
    ? { side, amount: amount.value, currency, homeAmount: amount.value }
    : undefined;
}

/** The amounts of a line with the amount in the currency it names, or `invalid`. */
function inNamed(
  posted: Amounts,
  own: Posting,
  named: string,
): Amounts | 'invalid' {
  const currency = CurrencyCode.safeParse(named);
  const amount = currency.success
    ? toMinorUnits(own.amount, currency.data)
    : undefined;
  return amount?.ok === true && own.side === posted.side
    ? { ...posted, amount: amount.value, currency: named }
    : 'invalid';
}

/** The amounts of a row, nothing when it posts nothing, or `invalid`. */
function amountsOf(
  cells: Cells,
  { currency, hasHome }: Money,
): Amounts | 'invalid' | undefined {
  const own = postingOf(cells, OWN);
  const home = hasHome ? postingOf(cells, HOME) : own;
  if (home === undefined) {
    return own === undefined ? undefined : 'invalid';
  }
  const posted = homeOnly(home, currency);
  const named = text(cells('currency'));
  if (posted === undefined || own === undefined || named === '') {
    return posted ?? 'invalid';
  }
  return inNamed(posted, own, named);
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

/** The description and the contact of a line, each only when the row has it. */
function namesOf(
  cells: Cells,
): Pick<z.input<typeof LedgerLine>, 'description' | 'contactId'> {
  const memo = text(cells('memo'));
  const contactId = contactOf(cells);
  return {
    ...(memo === '' ? {} : { description: memo }),
    ...(contactId === undefined ? {} : { contactId }),
  };
}

/** The line of one row, nothing when it posts nothing, or `invalid`. */
function draftOf(cells: Cells, money: Money): Draft | 'invalid' | undefined {
  const amounts = amountsOf(cells, money);
  const source = idOf(cells('txn_type'));
  const account = idOf(cells('account_name'));
  if (amounts === undefined || amounts === 'invalid') {
    return amounts;
  }
  if (account === undefined && amounts.homeAmount === 0) {
    return undefined;
  }
  if (source === undefined || account === undefined) {
    return 'invalid';
  }
  const type = text(cells('txn_type'));
  return {
    key: `${slug(type)}:${source}:${account}:${amounts.side}:${String(amounts.homeAmount)}`,
    fields: {
      ...sourceOf(type, source),
      date: text(cells('tx_date')),
      accountId: account,
      ...amounts,
      ...namesOf(cells),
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
  const money = {
    currency: currency.data,
    hasHome: keys.includes(HOME.debit) && keys.includes(HOME.credit),
  };
  const drafts = rows.map(row => draftOf(cellsOf(row, keys), money));
  const posted = drafts.flatMap(draft =>
    draft === undefined || draft === 'invalid' ? [] : [draft],
  );
  return drafts.includes('invalid') ? undefined : numbered(posted);
}
