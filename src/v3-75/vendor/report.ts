// The shape of a QuickBooks report, as far as reading its rows needs.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/generalledger
// and the report response model it links: Header, Columns with a ColKey in each column's MetaData,
// and Rows of type Section (Header, Rows, Summary) or Data (ColData of value and id, all strings).
// Rows hold rows, so each level is read as JSON here and checked by `ReportRow` as it is reached.
// A section of a statement can carry a group (for example Income) and a header whose cells name an
// account and its own amount (sandbox calls, 2026-12-20).

import type { JsonValue } from 'billfold/connector';
import { z } from 'zod';

// Rows inside rows, held as read-only JSON until each is checked.
const Json: z.ZodType<JsonValue> = z.json();

export const Cell = z
  .object({ value: z.string().optional(), id: z.string().optional() })
  .readonly();
export type Cell = z.infer<typeof Cell>;

const Rows = z
  .object({ Row: z.array(Json).readonly().default([]) })
  .readonly()
  .default({ Row: [] });

export const ReportRow = z
  .object({
    type: z.string().optional(),
    group: z.string().optional(),
    Header: z
      .object({ ColData: z.array(Cell).readonly().default([]) })
      .readonly()
      .optional(),
    ColData: z.array(Cell).readonly().default([]),
    Rows,
  })
  .readonly();
export type ReportRow = z.infer<typeof ReportRow>;

const Column = z
  .object({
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

/** The data rows of a report, in the order it shows them, inside every section. */
export function dataRows({
  Rows: top,
}: Report): readonly ReportRow[] | undefined {
  const found: ReportRow[] = [];
  const stack = top.Row.toReversed();
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const parsed = ReportRow.safeParse(next);
    if (!parsed.success) {
      return undefined;
    }
    if (parsed.data.type === 'Data') {
      found.push(parsed.data);
    }
    stack.push(...parsed.data.Rows.Row.toReversed());
  }
  return found;
}
