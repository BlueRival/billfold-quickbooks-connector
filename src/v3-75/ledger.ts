// Reads the ledger from the General Ledger report, in windows of days that fit in one answer.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/generalledger:
// GET reports/GeneralLedger with start_date and end_date (YYYY-MM-DD), accounting_method (Cash or
// Accrual), account (a comma list of account ids) and columns. Accrual basis holds every posting. A
// sandbox call on 2026-12-20 showed that account keeps only the rows of the accounts named.
// Reports have no pagination and an answer holds at most 400,000 cells (see vendor/report.ts). So a
// page asks for the whole range left, and halves the window while the answer is cut: when it carries
// the notice of a cut, or holds half the limit or more, since how cells are counted is not stated.
// The cursor holds the next day and twice the window that fit, so the windows grow back.

import {
  createError,
  decodeCursor,
  encodeCursor,
  err,
  ok,
} from '@billfold/server/connector';
import type {
  CallContext,
  LedgerHandler,
  Result,
} from '@billfold/server/connector';
import { LocalDate } from '@billfold/server';
import type { LedgerLine, LedgerQuery } from '@billfold/server';
import { z } from 'zod';
import type { Settings } from '../options';
import { ledgerLinesOf, REQUESTED } from './map/ledger';
import { readOf } from './request';
import { CUT_NOTICE, cellCount, Report } from './vendor/report';

const Cursor = z.strictObject({
  v: z.literal(2),
  from: LocalDate,
  days: z.number().int().positive(),
});

/** Half the cells the Developer FAQ allows in one answer. */
const FULL = 200_000;

/** The lines of an answer, `cut` when it does not hold them all, or undefined when it is not valid. */
const schema = z.json().transform(body => {
  if (JSON.stringify(body).includes(CUT_NOTICE)) {
    return 'cut';
  }
  const report = Report.safeParse(body);
  if (!report.success) {
    return undefined;
  }
  const cells = cellCount(report.data) ?? 0;
  return cells >= FULL ? 'cut' : ledgerLinesOf(report.data);
});

const DAY_MS = 86_400_000;

const dateOf = (time: number): LocalDate =>
  LocalDate.parse(new Date(time).toISOString().slice(0, 10));

const timeOf = (date: LocalDate): number =>
  new Date(`${date}T00:00:00Z`).getTime();

/** The day a number of days after a date. */
const plus = (date: LocalDate, days: number): LocalDate =>
  dateOf(timeOf(date) + days * DAY_MS);

/** The days from one date to another, both counted. */
const daysOf = (from: LocalDate, to: LocalDate): number =>
  Math.round((timeOf(to) - timeOf(from)) / DAY_MS) + 1;

interface Window {
  readonly from: LocalDate;
  readonly days: number;
}

/** The window this page starts with. */
function windowOf(query: LedgerQuery): Result<Window> {
  if (query.cursor === undefined) {
    return ok({ from: query.from, days: daysOf(query.from, query.to) });
  }
  const cursor = decodeCursor(query.cursor, Cursor);
  if (!cursor.ok) {
    return cursor;
  }
  const { from, days } = cursor.value;
  return from < query.from || from > query.to
    ? err(createError('cursor_expired'))
    : ok({ from, days });
}

/** The query a request is part of, and the days it asks for. */
interface Asked {
  readonly query: LedgerQuery;
  readonly from: LocalDate;
  readonly end: LocalDate;
}

function requestOf(
  settings: Settings,
  ctx: CallContext,
  { query, from, end }: Asked,
) {
  const request = readOf(settings, ctx, {
    path: 'reports/GeneralLedger',
    operation: 'ledger_line.list',
  });
  return {
    ...request,
    query: {
      ...request.query,
      start_date: from,
      end_date: end,
      accounting_method: 'Accrual',
      columns: REQUESTED.join(','),
      ...(query.accountIds === undefined
        ? {}
        : { account: query.accountIds.join(',') }),
    },
  };
}

/** The last day of a window, inside the query. */
function endOf({ from, days }: Window, query: LedgerQuery): LocalDate {
  const last = plus(from, days - 1);
  return query.to < last ? query.to : last;
}

interface Read {
  readonly items: readonly LedgerLine[];
  readonly end: LocalDate;
  readonly days: number;
}

/** The lines of the first window from the start that fits in one answer. */
async function readFrom(
  settings: Settings,
  ctx: CallContext,
  { query, window }: { readonly query: LedgerQuery; readonly window: Window },
): Promise<Result<Read>> {
  let days = window.days;
  while (days > 0) {
    const end = endOf({ from: window.from, days }, query);
    const found = await ctx.http.json(
      requestOf(settings, ctx, { query, from: window.from, end }),
      schema,
    );
    if (!found.ok) {
      return found;
    }
    const answer = found.value.value;
    if (answer === undefined) {
      return err(createError('response_invalid'));
    }
    if (answer !== 'cut') {
      return ok({ items: answer, end, days });
    }
    days = Math.floor(daysOf(window.from, end) / 2);
  }
  ctx.logger.error('ledger_day_too_large', { day: window.from });
  return err(createError('response_invalid'));
}

export function ledgerOf(settings: Settings): LedgerHandler {
  return {
    list: async (ctx, query) => {
      const window = windowOf(query);
      if (!window.ok || window.value.from > query.to) {
        return window.ok ? ok({ items: [] }) : window;
      }
      const read = await readFrom(settings, ctx, {
        query,
        window: window.value,
      });
      if (!read.ok) {
        return read;
      }
      const { items, end, days } = read.value;
      if (end >= query.to) {
        return ok({ items });
      }
      const from = plus(end, 1);
      const next = Math.min(days * 2, daysOf(from, query.to));
      return ok({
        items,
        nextCursor: encodeCursor({ v: 2, from, days: next }),
      });
    },
  };
}
