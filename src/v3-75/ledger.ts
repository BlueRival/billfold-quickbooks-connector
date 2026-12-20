// Reads the ledger from the General Ledger report, one calendar month to a page.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/generalledger:
// GET reports/GeneralLedger with start_date and end_date (YYYY-MM-DD), accounting_method (Cash or
// Accrual), account (a comma list of account ids) and columns. The page states no limit on the
// rows of a report and no way to page through one, so each request covers at most one month,
// to keep each answer small. Accrual basis holds every posting. A sandbox call on 2026-12-20
// showed that account keeps only the rows of the accounts named.

import {
  createError,
  decodeCursor,
  encodeCursor,
  err,
  ok,
} from 'billfold/connector';
import type { CallContext, LedgerHandler, Result } from 'billfold/connector';
import { LocalDate } from 'billfold';
import type { LedgerQuery } from 'billfold';
import { z } from 'zod';
import type { Settings } from '../options';
import { classify } from './classify';
import { COLUMNS, ledgerLinesOf } from './map/ledger';
import { readOf } from './request';
import { Report } from './vendor/report';

const Cursor = z.strictObject({ v: z.literal(1), from: LocalDate });

const schema = Report.transform(ledgerLinesOf);

const DAY_MS = 86_400_000;

const dateOf = (time: number): LocalDate =>
  LocalDate.parse(new Date(time).toISOString().slice(0, 10));

/** The last day of the month of a date. */
function monthEnd(date: LocalDate): LocalDate {
  const start = new Date(`${date}T00:00:00Z`);
  return dateOf(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
}

const dayAfter = (date: LocalDate): LocalDate =>
  dateOf(new Date(`${date}T00:00:00Z`).getTime() + DAY_MS);

/** The first day this page covers. */
function startOf(query: LedgerQuery): Result<LocalDate> {
  if (query.cursor === undefined) {
    return ok(query.from);
  }
  const cursor = decodeCursor(query.cursor, Cursor);
  if (!cursor.ok) {
    return cursor;
  }
  const { from } = cursor.value;
  return from < query.from || from > query.to
    ? err(createError('cursor_expired'))
    : ok(from);
}

function requestOf(
  settings: Settings,
  ctx: CallContext,
  query: LedgerQuery,
  [start, end]: readonly [LocalDate, LocalDate],
) {
  const request = readOf(
    settings,
    ctx,
    'reports/GeneralLedger',
    'ledger_line.list',
  );
  return {
    ...request,
    query: {
      ...request.query,
      start_date: start,
      end_date: end,
      accounting_method: 'Accrual',
      columns: COLUMNS.join(','),
      ...(query.accountIds === undefined
        ? {}
        : { account: query.accountIds.join(',') }),
    },
  };
}

export function ledgerOf(settings: Settings): LedgerHandler {
  return {
    list: async (ctx, query) => {
      const start = startOf(query);
      if (!start.ok || start.value > query.to) {
        return start.ok ? ok({ items: [] }) : start;
      }
      const last = monthEnd(start.value);
      const end = query.to < last ? query.to : last;
      const found = await ctx.http.json(
        requestOf(settings, ctx, query, [start.value, end]),
        schema,
        classify,
      );
      const items = found.ok ? found.value.value : undefined;
      if (!found.ok || items === undefined) {
        return found.ok ? err(createError('response_invalid')) : found;
      }
      return end < query.to
        ? ok({ items, nextCursor: encodeCursor({ v: 1, from: dayAfter(end) }) })
        : ok({ items });
    },
  };
}
