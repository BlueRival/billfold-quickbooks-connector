// Reads what the tax of a transaction is written with.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxcode.

import { ok } from '@billfold/server/connector';
import type { CallContext, Result } from '@billfold/server/connector';
import type { Settings } from '../options';
import type { TaxBooks, Taxed } from './map/document-tax';
import { codesOf, ratesOf } from './tax';

/** What the tax of a document is written with. QuickBooks works out a tax on top of the amounts. */
export async function taxBooks(
  ctx: CallContext,
  settings: Settings,
  mode: Taxed['taxMode'],
): Promise<Result<TaxBooks>> {
  const none = new Map<string, number>();
  if (mode === 'none') {
    return ok({ codes: [], rates: none });
  }
  const codes = await codesOf(ctx, settings, false);
  if (!codes.ok) {
    return codes;
  }
  const rates =
    mode === 'inclusive' ? await ratesOf(ctx, settings, codes.value) : ok(none);
  return rates.ok ? ok({ codes: codes.value, rates: rates.value }) : rates;
}
