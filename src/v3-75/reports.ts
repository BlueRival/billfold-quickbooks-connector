// Reads the trial balance, the profit and loss and the balance sheet from the vendor.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/trialbalance,
// https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/profitandloss and
// https://developer.intuit.com/app/developer/qbo/docs/api/accounting/report-entities/balancesheet:
// GET reports/<name> with start_date and end_date (YYYY-MM-DD) and accounting_method (Cash or
// Accrual); and from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// (AccountSubType RetainedEarnings). Settled in the sandbox on 2026-12-20:
// - the balance sheet folds the net income of every earlier fiscal year into the retained earnings
//   account, so that account shows its own balance plus that income;
// - a profit and loss may start on 1900-01-01, which takes in every earlier year;
// - without start_date, end_date is ignored and the report covers a period up to today. The trial
//   balance and the balance sheet are the same for any start_date, so they send 1900-01-01.

import { createError, err, ok } from 'billfold/connector';
import type {
  CallContext,
  HttpRequest,
  NativeBalanceSheet as Sheet,
  NativeRequests,
  ReportHandlers,
  Result,
} from 'billfold/connector';
import { NativeBalanceSheet } from 'billfold/connector';
import type { LocalDate, ReportBasis } from 'billfold';
import type { z } from 'zod';
import type { Settings } from '../options';
import { classify } from './classify';
import {
  BALANCE_SHEET,
  PROFIT_AND_LOSS,
  statementOf,
  trialBalancesOf,
} from './map/balances';
import type { Statement } from './map/balances';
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
  const request = readOf(settings, ctx, `reports/${name}`, operation);
  return { ...request, query: { ...request.query, ...query } };
}

/** The value a schema read from the answer, or `response_invalid` when it read nothing. */
async function read<T>(
  ctx: CallContext,
  request: HttpRequest,
  schema: z.ZodType<T | undefined>,
): Promise<Result<T>> {
  const found = await ctx.http.json(request, schema, classify);
  if (!found.ok) {
    return found;
  }
  const { value } = found.value;
  return value === undefined ? err(createError('response_invalid')) : ok(value);
}

/** The balance sheet with the net income of earlier years moved out of retained earnings. */
function split(
  shown: Statement,
  retainedId: string,
  priorIncome: number,
): Sheet | undefined {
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

const OPERATION = 'report.balance_sheet';

/** The id of the one retained earnings account, or `response_invalid`. */
async function retainedOf(
  settings: Settings,
  ctx: CallContext,
): Promise<Result<string>> {
  const statement =
    "select * from Account where AccountSubType = 'RetainedEarnings'";
  const ids = await read(
    ctx,
    { ...queryOf(settings, ctx, statement), operation: OPERATION },
    retainedSchema,
  );
  const [id, ...more] = ids.ok ? ids.value : [];
  if (!ids.ok || id === undefined || more.length > 0) {
    return ids.ok ? err(createError('response_invalid')) : ids;
  }
  return ok(id);
}

async function balanceSheet(
  settings: Settings,
  ctx: CallContext,
  { asOf, basis, fiscalYearStart }: NativeRequests['balance_sheet'],
): Promise<Result<Sheet>> {
  const method = { accounting_method: METHOD[basis] };
  const shown = await read(
    ctx,
    reportOf(settings, ctx, {
      name: 'BalanceSheet',
      operation: OPERATION,
      query: { start_date: FIRST_DAY, end_date: asOf, ...method },
    }),
    sheetSchema,
  );
  if (!shown.ok) {
    return shown;
  }
  const retained = await retainedOf(settings, ctx);
  if (!retained.ok) {
    return retained;
  }
  const prior = await read(
    ctx,
    reportOf(settings, ctx, {
      name: 'ProfitAndLoss',
      operation: OPERATION,
      query: {
        start_date: FIRST_DAY,
        end_date: dayBefore(fiscalYearStart),
        ...method,
      },
    }),
    profitSchema,
  );
  if (!prior.ok) {
    return prior;
  }
  // The net income is the credit balance of the income and expense accounts together.
  const income =
    0 - prior.value.balances.reduce((sum, one) => sum + one.balance, 0);
  const sheet = split(shown.value, retained.value, income);
  return sheet === undefined ? err(createError('response_invalid')) : ok(sheet);
}

export function reportsOf(settings: Settings): ReportHandlers {
  return {
    trial_balance: async (ctx, { asOf, basis }) =>
      await read(
        ctx,
        reportOf(settings, ctx, {
          name: 'TrialBalance',
          operation: 'report.trial_balance',
          query: {
            start_date: FIRST_DAY,
            end_date: asOf,
            accounting_method: METHOD[basis],
          },
        }),
        trialSchema,
      ),
    profit_and_loss: async (ctx, { from, to, basis }) => {
      const statement = await read(
        ctx,
        reportOf(settings, ctx, {
          name: 'ProfitAndLoss',
          operation: 'report.profit_and_loss',
          query: {
            start_date: from,
            end_date: to,
            accounting_method: METHOD[basis],
          },
        }),
        profitSchema,
      );
      return statement.ok
        ? ok({ balances: statement.value.balances })
        : statement;
    },
    balance_sheet: async (ctx, request) =>
      await balanceSheet(settings, ctx, request),
  };
}
