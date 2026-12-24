// The shape of a QuickBooks report, as far as reading its rows needs.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/generalledger
// and the report response model it links: Header, Columns with a ColKey in each column's MetaData,
// and Rows of type Section (Header, Rows, Summary) or Data (ColData of value and id, all strings).
// Rows hold rows, so each level is read as JSON here and checked by `ReportRow` as it is reached.
// A section of a statement can carry a group (for example Income) and a header whose cells name an
// account and its own amount (sandbox calls, 2026-12-20).
// The Developer FAQ (https://help.developer.intuit.com/s/faqs, Reports and LinkedTransactions, read
// 2026-12-20) states that reports have no pagination, that an answer holds at most 400,000 cells, and
// that an answer over the limit should end with the notice in `CUT_NOTICE`. It does not say how cells
// are counted or where the notice sits.

import type { JsonValue } from '@billfold/server/connector';
import { z } from 'zod';

// Rows inside rows, held as read-only JSON until each is checked.
const Json: z.ZodType<JsonValue> = z.json();

export const Cell = z
  .object({ value: z.string().optional(), id: z.string().optional() })
  .readonly();
export type Cell = z.infer<typeof Cell>;

/** The notice at the end of an answer that was cut at the size limit. */
export const CUT_NOTICE = 'Unable to display more data';

const Line = z
  .object({ ColData: z.array(Cell).readonly().default([]) })
  .readonly()
  .optional();

const Rows = z
  .object({ Row: z.array(Json).readonly().default([]) })
  .readonly()
  .default({ Row: [] });

export const ReportRow = z
  .object({
    type: z.string().optional(),
    group: z.string().optional(),
    Header: Line,
    Summary: Line,
    ColData: z.array(Cell).readonly().default([]),
    Rows,
  })
  .readonly();
export type ReportRow = z.infer<typeof ReportRow>;

const Column = z
  .object({
    ColTitle: z.string().optional(),
    ColType: z.string().optional(),
    MetaData: z
      .array(z.object({ Name: z.string(), Value: z.string() }).readonly())
      .readonly()
      .default([]),
  })
  .readonly();

export const Report = z
  .object({
    Header: z.object({ Currency: z.string() }).readonly(),
    Columns: z.object({ Column: z.array(Column).readonly() }).readonly(),
    Rows,
  })
  .readonly();
export type Report = z.infer<typeof Report>;

/** The key of each column, in order, for example `tx_date`. */
export const columnKeys = ({ Columns }: Report): readonly string[] =>
  Columns.Column.map(
    ({ MetaData }) =>
      MetaData.find(({ Name }) => Name === 'ColKey')?.Value ?? '',
  );

/** Every row of a report, sections included, in the order it shows them. */
export function allRows({
  Rows: top,
}: Report): readonly ReportRow[] | undefined {
  const found: ReportRow[] = [];
  const stack = top.Row.toReversed();
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const parsed = ReportRow.safeParse(next);
    if (!parsed.success) {
      return undefined;
    }
    found.push(parsed.data);
    stack.push(...parsed.data.Rows.Row.toReversed());
  }
  return found;
}

/** The data rows of a report, in the order it shows them, inside every section. */
export const dataRows = (report: Report): readonly ReportRow[] | undefined =>
  allRows(report)?.filter(({ type }) => type === 'Data');

/**
 * The cells of a report, counted as its columns times its lines: each data row, and the header and
 * the summary of each section.
 */
export function cellCount(report: Report): number | undefined {
  const lines = allRows(report)?.reduce(
    (sum, { type, Header, Summary }) =>
      sum +
      (type === 'Data' ? 1 : 0) +
      (Header === undefined ? 0 : 1) +
      (Summary === undefined ? 0 : 1),
    0,
  );
  return lines === undefined ? undefined : lines * report.Columns.Column.length;
}
