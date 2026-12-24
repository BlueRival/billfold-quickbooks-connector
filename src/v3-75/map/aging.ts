// Maps the Aged Receivables and Aged Payables reports to what each contact owes or is owed.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/aragingsummary
// and https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/apagingsummary,
// and settled in the sandbox on 2026-12-20:
// - the columns are the contact, then Current, 1 - 30, 31 - 60, 61 - 90, 91 and Over, and Total,
//   the same buckets as core's; the first column has the type Customer or Vendor;
// - a contact at the top level is a row with no type, its id in the first cell. A parent customer
//   is a section whose header carries its id, with its sub customers inside as Data rows;
// - a GrandTotal section only sums. The rows add up to it, column by column.

import { NativeAging } from '@billfold/server/connector';
import type { CurrencyCode } from '@billfold/server';
import { allRows } from '../vendor/report';
import type { Cell, Report, ReportRow } from '../vendor/report';
import { currencyOf, minorOf } from './amounts';

/** The titles of the columns, in lower case: the contact, the five buckets, the total. */
const TITLES = [
  '',
  'current',
  '1 - 30',
  '31 - 60',
  '61 - 90',
  '91 and over',
  'total',
] as const;

const AMOUNTS = TITLES.length - 1;

/** Whose report it is: the prefix of the contact ids and the type of the first column. */
export interface Side {
  readonly prefix: 'customer' | 'vendor';
  readonly column: 'Customer' | 'Vendor';
}

export const CUSTOMERS: Side = { prefix: 'customer', column: 'Customer' };
export const VENDORS: Side = { prefix: 'vendor', column: 'Vendor' };

/** One line of the report: the contact, the amount in each bucket, and the total. */
interface Line {
  readonly id: string;
  readonly amounts: readonly number[];
}

function fits({ Columns }: Report, side: Side): boolean {
  const columns = Columns.Column;
  return (
    columns[0]?.ColType === side.column &&
    columns.length === TITLES.length &&
    columns.every(
      ({ ColTitle }, index) => ColTitle?.toLowerCase() === TITLES[index],
    )
  );
}

/** The amounts in the cells after the first, or nothing when there are not six that read. */
function amountsOf(
  cells: readonly Cell[],
  currency: CurrencyCode,
): readonly number[] | undefined {
  const read = cells.slice(1).map(cell => minorOf(cell.value ?? '', currency));
  const amounts = read.flatMap(one => (one.ok ? [one.value] : []));
  return cells.length === TITLES.length && amounts.length === AMOUNTS
    ? amounts
    : undefined;
}

type Cells = readonly [Cell, ...Cell[]];

const filled = (cells: readonly Cell[]): cells is Cells => cells.length > 0;

/** The cells of each contact in a row: those of a parent's header, and those of the row. */
const contactCells = (row: ReportRow): readonly Cells[] =>
  [row.Header?.ColData ?? [], row.ColData].filter(filled);

const sum = (amounts: readonly number[]): number =>
  amounts.reduce((total, one) => total + one, 0);

/** Each contact line of the report, or nothing when one has no contact or does not add up. */
function linesOf(
  rows: readonly ReportRow[],
  currency: CurrencyCode,
): readonly Line[] | undefined {
  const lines: Line[] = [];
  for (const cells of rows.flatMap(contactCells)) {
    const id = cells[0].id ?? '';
    const amounts = amountsOf(cells, currency);
    if (id === '' || amounts === undefined) {
      return undefined;
    }
    if (sum(amounts.slice(0, -1)) !== amounts.at(-1)) {
      return undefined;
    }
    lines.push({ id, amounts });
  }
  return lines;
}

/** Whether the lines add up to the grand total, column by column. No rows need no total. */
function addsUp(
  lines: readonly Line[],
  rows: readonly ReportRow[],
  currency: CurrencyCode,
): boolean {
  const summary = rows.find(({ group }) => group === 'GrandTotal')?.Summary;
  if (summary === undefined) {
    return lines.length === 0;
  }
  const totals = amountsOf(summary.ColData, currency);
  const columnSum = (column: number): number =>
    sum(lines.flatMap(one => one.amounts.slice(column, column + 1)));
  return totals?.every((total, column) => columnSum(column) === total) === true;
}

/** What each contact owes or is owed, or nothing when the report cannot be read in full. */
export function agingOf(report: Report, side: Side): NativeAging | undefined {
  const currency = currencyOf(report);
  const rows = allRows(report);
  if (currency === undefined || rows === undefined || !fits(report, side)) {
    return undefined;
  }
  const lines = linesOf(rows, currency);
  if (lines === undefined || !addsUp(lines, rows, currency)) {
    return undefined;
  }
  return NativeAging.safeParse({
    contacts: lines.map(({ id, amounts }) => ({
      contactId: `${side.prefix}:${id}`,
      amounts: amounts.slice(0, -1),
    })),
  }).data;
}
