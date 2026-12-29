// The exchange rate of a new transaction for which the host gives none.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/exchangerate
// Sandbox companies in the US, Canada and the UK, 2026-12-28: a transaction in a foreign currency with no
// ExchangeRate is saved at the rate 1, with no error. The entity answers the rate of a day, 1 for the home
// currency, also in a company with one currency, and an empty record when it has none.

import { createError, err, ok } from '@billfold/server/connector';
import type { CallContext, Result } from '@billfold/server/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import { readOf } from './request';
import type { Body } from './request';

/** A transaction in a currency, with no rate. An account and a contact have a currency and no date. */
const Unrated = z.object({
  CurrencyRef: z.object({ value: z.string() }),
  TxnDate: z.string(),
  ExchangeRate: z.undefined().optional(),
});

const RateResponse = z.object({
  ExchangeRate: z.object({ Rate: z.number().positive().optional() }),
});

const NONE = 'QuickBooks has no exchange rate for this currency on that day.';

/** The rate to add to a new record: none when it has one, takes none, or is in the home currency. */
export async function rateOf(
  ctx: CallContext,
  settings: Settings,
  { body, operation }: { readonly body: Body; readonly operation: string },
): Promise<Result<Body>> {
  const unrated = Unrated.safeParse(body);
  if (!unrated.success) {
    return ok({});
  }
  const { CurrencyRef: currency, TxnDate: asofdate } = unrated.data;
  const request = readOf(settings, ctx, { path: 'exchangerate', operation });
  const query = {
    ...request.query,
    sourcecurrencycode: currency.value,
    asofdate,
  };
  const found = await ctx.http.json({ ...request, query }, RateResponse);
  if (!found.ok) {
    return found;
  }
  const { Rate: rate } = found.value.value.ExchangeRate;
  if (rate === undefined) {
    const issues = [{ path: 'exchangeRate', message: NONE }];
    return err(createError('validation_failed', { issues }));
  }
  return ok(rate === 1 ? {} : { ExchangeRate: rate });
}
