// Reads tax codes as unified tax rates (see ./map/tax.ts).
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxcode
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxrate
// Sandbox calls, 2026-12-20: only a query with no filter answers with the pseudo codes TAX, NON and
// CustomSalesTax, and it ignores MAXRESULTS, so a list is one page of every code. "Active = false"
// answers with the inactive codes. The plain query has them too (sandbox, 2026-12-26), so they are
// taken out of it and each code is listed once. A read of `taxcode/NON` is refused (fault 2030), so a read
// finds the code in the list. A query of TaxRate by Id answers with the rates of those ids.

import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  HandlerOf,
  Result,
} from '@billfold/server/connector';
import type { TaxRate as UnifiedTaxRate } from '@billfold/server';
import type { Settings } from '../options';
import { taxRateFrom } from './map/tax';
import { byIds, mapped, safe } from './reads';
import { queryOf } from './request';
import { TaxCodeQueryResponse, TaxRateQueryResponse } from './vendor/tax';
import type { TaxCode } from './vendor/tax';

const CODES = TaxCodeQueryResponse.transform(
  ({ QueryResponse }) => QueryResponse.TaxCode,
);
const RATES = TaxRateQueryResponse.transform(
  ({ QueryResponse }) => QueryResponse.TaxRate,
);

async function codesWhere(
  ctx: CallContext,
  settings: Settings,
  statement: string,
): Promise<Result<readonly TaxCode[]>> {
  const found = await ctx.http.json(queryOf(settings, ctx, statement), CODES);
  return found.ok ? ok(found.value.value) : found;
}

/** Every code in use, and those out of use too when asked for. */
export async function codesOf(
  ctx: CallContext,
  settings: Settings,
  archived: boolean,
): Promise<Result<readonly TaxCode[]>> {
  const all = await codesWhere(ctx, settings, 'select * from TaxCode');
  if (!all.ok) {
    return all;
  }
  const active = all.value.filter(code => code.Active);
  if (!archived) {
    return ok(active);
  }
  const inactive = await codesWhere(
    ctx,
    settings,
    'select * from TaxCode where Active = false',
  );
  return inactive.ok ? ok([...active, ...inactive.value]) : inactive;
}

/** The value of each rate the codes name, by its id. */
export async function ratesOf(
  ctx: CallContext,
  settings: Settings,
  codes: readonly TaxCode[],
): Promise<Result<ReadonlyMap<string, number>>> {
  const ids = safe(
    codes.flatMap(({ SalesTaxRateList = [], PurchaseTaxRateList = [] }) =>
      [...SalesTaxRateList, ...PurchaseTaxRateList].map(
        ({ TaxRateRef }) => TaxRateRef.value,
      ),
    ),
  );
  const found =
    ids.length === 0
      ? ok([])
      : await byIds(ctx, settings, { entity: 'TaxRate', ids, schema: RATES });
  return found.ok
    ? ok(
        new Map(
          found.value.flatMap(({ Id, RateValue }) =>
            RateValue === undefined ? [] : [[Id, RateValue] as const],
          ),
        ),
      )
    : found;
}

/** Every unified rate, or the first failure, or a refusal of a code that cannot be read. */
async function allOf(
  ctx: CallContext,
  settings: Settings,
  archived: boolean,
): Promise<Result<readonly UnifiedTaxRate[]>> {
  const codes = await codesOf(ctx, settings, archived);
  if (!codes.ok) {
    return codes;
  }
  const rates = await ratesOf(ctx, settings, codes.value);
  if (!rates.ok) {
    return rates;
  }
  const records = mapped(
    codes.value.map(code => taxRateFrom(code, rates.value)),
  );
  return records === undefined
    ? err(createError('response_invalid'))
    : ok(records);
}

/** The unified rate with this id, in use or not. */
export async function taxRateOf(
  ctx: CallContext,
  settings: Settings,
  id: string,
): Promise<Result<UnifiedTaxRate>> {
  const items = await allOf(ctx, settings, true);
  if (!items.ok) {
    return items;
  }
  const item = items.value.find(one => one.id === id);
  return item === undefined ? err(createError('not_found')) : ok(item);
}

export function taxRatesOf(
  settings: Settings,
): Pick<HandlerOf<'tax_rate'>, 'list' | 'get'> {
  return {
    list: async (ctx, query) => {
      if (query.cursor !== undefined) {
        return err(createError('cursor_expired'));
      }
      const items = await allOf(ctx, settings, query.includeArchived === true);
      return items.ok ? ok({ items: items.value }) : items;
    },
    get: async (ctx, id) => await taxRateOf(ctx, settings, id),
  };
}
