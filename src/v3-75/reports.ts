// Reads the trial balance, the profit and loss and the balance sheet from the vendor.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/trialbalance,
// https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/profitandloss and
// https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/balancesheet:
// GET reports/<name> with start_date and end_date (YYYY-MM-DD) and accounting_method (Cash or
// Accrual); and from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// (AccountSubType RetainedEarnings). Settled in the sandbox on 2026-12-20:
// - the trial balance and the balance sheet fold the net income of every earlier fiscal year into
//   the retained earnings account, so that account shows its own balance plus that income, and the
//   trial balance shows the income and expense accounts for the current fiscal year only;
// - a profit and loss may start on 1900-01-01, which takes in every earlier year;
// - without start_date, end_date is ignored and the report covers a period up to today. The trial
//   balance and the balance sheet are the same for any start_date, so they send 1900-01-01.

import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  HttpRequest,
  NativeBalances as Balances,
  NativeAging,
  NativeBalanceSheet as Sheet,
  NativeRequests,
  ReportHandlers,
  Result,
} from '@billfold/server/connector';
import { NativeBalances, NativeBalanceSheet } from '@billfold/server/connector';
import type { LocalDate, ReportBasis } from '@billfold/server';
import type { z } from 'zod';
import type { Settings } from '../options';
import {
  BALANCE_SHEET,
  PROFIT_AND_LOSS,
  statementOf,
  trialBalancesOf,
} from './map/balances';
import type { Statement } from './map/balances';
import { agingOf, CUSTOMERS, VENDORS } from './map/aging';
import type { Side } from './map/aging';
import { queryOf, readOf } from './request';
import { AccountQueryResponse } from './vendor/account';
import { Report } from './vendor/report';

const METHOD: Readonly<Record<ReportBasis, string>> = {
  accrual: 'Accrual',
  cash: 'Cash',
};

const FIRST_DAY = '1900-01-01';
const DAY_MS = 86_400_000;

const trialSchema = Report.transform(trialBalancesOf);
const profitSchema = Report.transform(report =>
  statementOf(report, PROFIT_AND_LOSS),
);
const sheetSchema = Report.transform(report =>
  statementOf(report, BALANCE_SHEET),
);
const retainedSchema = AccountQueryResponse.transform(({ QueryResponse }) =>
  QueryResponse.Account.map(({ Id }) => Id),
);

const dayBefore = (date: LocalDate): string =>
  new Date(new Date(`${date}T00:00:00Z`).getTime() - DAY_MS)
    .toISOString()
    .slice(0, 10);

interface Asked {
  readonly name: string;
  readonly operation: string;
  readonly query: Readonly<Record<string, string>>;
}

function reportOf(
  settings: Settings,
  ctx: CallContext,
  { name, operation, query }: Asked,
): HttpRequest {
  const path = `reports/${name}`;
  const request = readOf(settings, ctx, { path, operation });
  return { ...request, query: { ...request.query, ...query } };
}

/** The value a schema read from the answer, or `response_invalid` when it read nothing. */
async function read<T>(
  ctx: CallContext,
  request: HttpRequest,
  schema: z.ZodType<T | undefined>,
): Promise<Result<T>> {
  const found = await ctx.http.json(request, schema);
  if (!found.ok) {
    return found;
  }
  const { value } = found.value;
  return value === undefined ? err(createError('response_invalid')) : ok(value);
}

/** What the vendor folded into retained earnings: the balances of every earlier fiscal year. */
interface Folded {
  readonly retainedId: string;
  readonly prior: Balances['balances'];
}

/** The sum of balances, debit positive. */
const sumOf = (balances: Balances['balances']): number =>
  balances.reduce((sum, one) => sum + one.balance, 0);

/** The trial balance with the earlier years moved out of retained earnings and back to their accounts. */
function unfold(
  shown: Balances,
  { retainedId, prior }: Folded,
): Balances | undefined {
  const earlier = new Map(prior.map(one => [one.accountId, one.balance]));
  const folded = sumOf(prior);
  const shownIds = new Set<string>(
    shown.balances.map(({ accountId }) => accountId),
  );
  const moved = shown.balances.map(({ accountId, balance }) => ({
    accountId,
    balance:
      balance +
      (earlier.get(accountId) ?? 0) -
      (accountId === retainedId ? folded : 0),
  }));
  const retained = shownIds.has(retainedId)
    ? []
    : [{ accountId: retainedId, balance: 0 - folded }];
  const added = prior.filter(({ accountId }) => !shownIds.has(accountId));
  return NativeBalances.safeParse({
    balances: [...moved, ...added, ...retained].filter(
      ({ balance }) => balance !== 0,
    ),
  }).data;
}

/** The balance sheet with the net income of earlier years moved out of retained earnings. */
function split(
  shown: Statement,
  { retainedId, prior }: Folded,
): Sheet | undefined {
  // The net income is the credit balance of the income and expense accounts together.
  const priorIncome = 0 - sumOf(prior);
  const stated = shown.balances.find(
    ({ accountId }) => accountId === retainedId,
  );
  const own = (stated?.balance ?? 0) + priorIncome;
  const others = shown.balances.filter(
    ({ accountId }) => accountId !== retainedId,
  );
  return NativeBalanceSheet.safeParse({
    balances:
      own === 0 ? others : [...others, { accountId: retainedId, balance: own }],
    retainedEarnings: priorIncome,
    currentYearEarnings: shown.earnings,
  }).data;
}

/** The id of the one retained earnings account, or `response_invalid`. */
async function retainedOf(
  settings: Settings,
  ctx: CallContext,
  operation: string,
): Promise<Result<string>> {
  const statement =
    "select * from Account where AccountSubType = 'RetainedEarnings'";
  const ids = await read(
    ctx,
    { ...queryOf(settings, ctx, statement), operation },
    retainedSchema,
  );
  const [id, ...more] = ids.ok ? ids.value : [];
  if (!ids.ok || id === undefined || more.length > 0) {
    return ids.ok ? err(createError('response_invalid')) : ids;
  }
  return ok(id);
}

interface Day {
  readonly operation: string;
  readonly request: NativeRequests['trial_balance' | 'balance_sheet'];
}

/** What the vendor folded into retained earnings before the fiscal year of the day. */
async function foldedOf(
  settings: Settings,
  ctx: CallContext,
  { operation, request: { basis, fiscalYearStart } }: Day,
): Promise<Result<Folded>> {
  const retainedId = await retainedOf(settings, ctx, operation);
  if (!retainedId.ok) {
    return retainedId;
  }
  const prior = await read(
    ctx,
    reportOf(settings, ctx, {
      name: 'ProfitAndLoss',
      operation,
      query: {
        start_date: FIRST_DAY,
        end_date: dayBefore(fiscalYearStart),
        accounting_method: METHOD[basis],
      },
    }),
    profitSchema,
  );
  return prior.ok
    ? ok({ retainedId: retainedId.value, prior: prior.value.balances })
    : prior;
}

/** The request for a report of one day, which covers every year up to it. */
const dayRequest = (
  settings: Settings,
  ctx: CallContext,
  { name, operation, request }: Day & { readonly name: string },
): HttpRequest =>
  reportOf(settings, ctx, {
    name,
    operation,
    query: {
      start_date: FIRST_DAY,
      end_date: request.asOf,
      accounting_method: METHOD[request.basis],
    },
  });

/** A report of one day, read from the vendor with the earlier years taken out of retained earnings. */
async function onDay<S, T>(
  settings: Settings,
  ctx: CallContext,
  day: Day & {
    readonly name: string;
    readonly schema: z.ZodType<S | undefined>;
    readonly unfold: (shown: S, folded: Folded) => T | undefined;
  },
): Promise<Result<T>> {
  const shown = await read(ctx, dayRequest(settings, ctx, day), day.schema);
  if (!shown.ok) {
    return shown;
  }
  const folded = await foldedOf(settings, ctx, day);
  if (!folded.ok) {
    return folded;
  }
  const report = day.unfold(shown.value, folded.value);
  return report === undefined
    ? err(createError('response_invalid'))
    : ok(report);
}

interface AgedAsked {
  readonly name: string;
  readonly operation: string;
  readonly side: Side;
}

/** What each contact owes or is owed on the day, aged by that day. */
async function agedOf(
  settings: Settings,
  ctx: CallContext,
  { name, operation, side, asOf }: AgedAsked & { readonly asOf: LocalDate },
): Promise<Result<NativeAging>> {
  return await read(
    ctx,
    reportOf(settings, ctx, {
      name,
      operation,
      query: { report_date: asOf, aging_method: 'Report_Date' },
    }),
    Report.transform(report => agingOf(report, side)),
  );
}

const RECEIVABLES: AgedAsked = {
  name: 'AgedReceivables',
  operation: 'report.aged_receivables',
  side: CUSTOMERS,
};

const PAYABLES: AgedAsked = {
  name: 'AgedPayables',
  operation: 'report.aged_payables',
  side: VENDORS,
};

async function profitOf(
  settings: Settings,
  ctx: CallContext,
  { from, to, basis }: NativeRequests['profit_and_loss'],
): Promise<Result<Balances>> {
  const request = reportOf(settings, ctx, {
    name: 'ProfitAndLoss',
    operation: 'report.profit_and_loss',
    query: {
      start_date: from,
      end_date: to,
      accounting_method: METHOD[basis],
    },
  });
  const statement = await read(ctx, request, profitSchema);
  return statement.ok ? ok({ balances: statement.value.balances }) : statement;
}

export function reportsOf(settings: Settings): ReportHandlers {
  return {
    trial_balance: async (ctx, request) =>
      await onDay(settings, ctx, {
        name: 'TrialBalance',
        operation: 'report.trial_balance',
        schema: trialSchema,
        unfold,
        request,
      }),
    profit_and_loss: async (ctx, request) =>
      await profitOf(settings, ctx, request),
    balance_sheet: async (ctx, request) =>
      await onDay(settings, ctx, {
        name: 'BalanceSheet',
        operation: 'report.balance_sheet',
        schema: sheetSchema,
        unfold: split,
        request,
      }),
    aged_receivables: async (ctx, { asOf }) =>
      await agedOf(settings, ctx, { ...RECEIVABLES, asOf }),
    aged_payables: async (ctx, { asOf }) =>
      await agedOf(settings, ctx, { ...PAYABLES, asOf }),
  };
}
