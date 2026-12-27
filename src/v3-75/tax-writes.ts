// Creates tax rates.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxservice
// A create makes a TaxCode with one new TaxRate of the same name, for the agency of the rate that the host
// names in `reportedLikeId`. Sandbox calls, 2026-12-27:
// - In the US the new TaxRate gets the line of the tax return by itself. In the UK it gets none, so ./inspect.ts
//   offers the create in the US only.
// - The answer is the TaxCode's id, and a second call with the same `requestid` answers it again.
// - A rate keeps 5 decimals, and loses more without an error. A name with a colon or a quote, or of more
//   than 100 characters, is fault 2040, and one that a code or a rate has is fault 6240.
// - Neither a TaxCode nor a TaxRate can be changed or deleted (fault 500).

import type { TaxRate, TaxRateCreate } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  HandlerOf,
  Result,
} from '@billfold/server/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import { classifyFor } from './classify';
import { byIds, safe } from './reads';
import { writeOf } from './request';
import { codesOf, taxRateOf } from './tax';
import { TaxRateQueryResponse } from './vendor/tax';

const CREATE = {
  path: 'taxservice/taxcode',
  operation: 'tax_rate.create',
} as const;
const FIELDS = new Map([['TaxService.TaxCode', 'name']]);

const Saved = z.object({ TaxCodeId: z.string().min(1) });
const AGENCIES = TaxRateQueryResponse.transform(({ QueryResponse }) =>
  QueryResponse.TaxRate.map(({ AgencyRef }) => AgencyRef?.value),
);

const LONG_RATE = {
  path: 'ratePercent',
  message: 'Give a percentage with at most 5 decimals.',
};
const NO_AGENCY = {
  path: 'reportedLikeId',
  message: 'Give a tax rate for sales that belongs to one tax authority.',
};

/** The one agency of the active code with this id, for its sales. */
async function agencyOf(
  ctx: CallContext,
  settings: Settings,
  id: string | undefined,
): Promise<Result<string>> {
  const codes = await codesOf(ctx, settings, false);
  if (!codes.ok) {
    return codes;
  }
  const { SalesTaxRateList = [] } =
    codes.value.find(({ Id }) => Id === id) ?? {};
  const ids = safe(SalesTaxRateList.map(({ TaxRateRef }) => TaxRateRef.value));
  const found =
    ids.length === 0
      ? ok([])
      : await byIds(ctx, settings, {
          entity: 'TaxRate',
          ids,
          schema: AGENCIES,
        });
  if (!found.ok) {
    return found;
  }
  const [agency, ...others] = new Set(found.value);
  return agency === undefined || others.length > 0
    ? err(createError('rejected', { reason: 'other', issues: [NO_AGENCY] }))
    : ok(agency);
}

const isLong = (percent: string): boolean =>
  (percent.split('.')[1] ?? '').length > 5;

async function createRate(
  ctx: CallContext,
  settings: Settings,
  { input, key }: { readonly input: TaxRateCreate; readonly key?: string },
): Promise<Result<TaxRate>> {
  const { name, ratePercent, reportedLikeId } = input;
  if (isLong(ratePercent)) {
    return err(createError('unsupported', { issues: [LONG_RATE] }));
  }
  const agency = await agencyOf(ctx, settings, reportedLikeId);
  if (!agency.ok) {
    return agency;
  }
  const rate = {
    TaxRateName: name,
    RateValue: ratePercent,
    TaxAgencyId: agency.value,
    TaxApplicableOn: 'Sales',
  };
  const body = { TaxCode: name, TaxRateDetails: [rate] };
  const request = writeOf(settings, ctx, { ...CREATE, body, key });
  const saved = await ctx.http.json(request, Saved, classifyFor(FIELDS));
  return saved.ok
    ? await taxRateOf(ctx, settings, saved.value.value.TaxCodeId)
    : saved;
}

export const taxWrites = (
  settings: Settings,
): Pick<HandlerOf<'tax_rate'>, 'create'> => ({
  create: async (ctx, input, options) =>
    await createRate(ctx, settings, { input, ...options }),
});
