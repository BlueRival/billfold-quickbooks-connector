// TaxCode to the unified tax rate.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxcode
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxrate
// A line names a TaxCode, so the unified tax rate is the code, and its rate is the sum of the
// taxes of each TaxRate it names. The pages do not say how the ways to charge a rate compound. By
// calls to a sandbox company in Canada, 2026-12-24, in the order of TaxOrder:
// - TaxOnAmount is charged on the amount;
// - TaxOnTax is charged on the tax just before it, and on no earlier one;
// - TaxOnAmountPlusTax is charged on the amount and the tax just before it, and on no earlier one.
// A code is left out when its sales and purchase rates differ, when it has no rate, and when it
// names a rate that has no value. A UK reverse charge code holds a rate and its opposite, which add up to 0
// percent (sandbox, 2026-12-23). The code that is not taxable (the pseudo code NON) is a rate of 0 percent.

import { TaxRate } from '@billfold/server';
import type { Detail, TaxCode } from '../vendor/tax';
import { LEFT_OUT, present, timesOf } from './common';
import type { Mapped } from './common';

/** The pseudo code of a taxable US line. It stands for the one tax code of the document. */
export const DOCUMENT_CODE = 'TAX';
/** The pseudo code of a line that is not taxable. */
export const NOT_TAXABLE = 'NON';

const DIGITS = /^(-?)(\d+)(?:\.(\d+))?$/;

/** The number times ten to the power of the scale, or nothing when it is not plain or too fine. */
function scaled(value: number | undefined, scale: number): bigint | undefined {
  const [, sign = '', whole, fraction = ''] = DIGITS.exec(String(value)) ?? [];
  return whole === undefined || fraction.length > scale
    ? undefined
    : BigInt(sign + whole + fraction.padEnd(scale, '0'));
}

/** Fine enough for three rates of three decimals, each charged on the one before. */
const SCALE = 15;
/** The whole amount, 100 percent. */
export const WHOLE = 100n * 10n ** BigInt(SCALE);

/** The scaled number as a decimal string. */
function textOf(total: bigint): string {
  const digits = total.toString().padStart(SCALE + 1, '0');
  const point = digits.length - SCALE;
  let end = digits.length;
  while (end > point && digits.endsWith('0', end)) {
    end -= 1;
  }
  return end === point
    ? digits.slice(0, point)
    : `${digits.slice(0, point)}.${digits.slice(point, end)}`;
}

/** What a rate is charged on, in percent of the amount, or nothing when it is not known. */
function baseOf(
  type: string | undefined,
  before: bigint | undefined,
): bigint | undefined {
  if (type === 'TaxOnAmount') {
    return WHOLE;
  }
  if (before === undefined) {
    return undefined;
  }
  return type === 'TaxOnTax'
    ? before
    : type === 'TaxOnAmountPlusTax'
      ? WHOLE + before
      : undefined;
}

/** What one TaxRate of a code charges, as a scaled percent of the amount of the line. */
export interface Share {
  readonly rateId: string;
  readonly percent: bigint;
}

/**
 * What each rate of one list charges, or nothing when a rate is missing or not plain, when what
 * it is charged on is not known, or when the sum is below zero.
 */
export function sharesOf(
  details: readonly Detail[],
  rates: ReadonlyMap<string, number>,
): readonly Share[] | undefined {
  const shares: Share[] = [];
  for (const { TaxRateRef, TaxTypeApplicable } of details.toSorted(
    (one, other) => one.TaxOrder - other.TaxOrder,
  )) {
    const value = scaled(rates.get(TaxRateRef.value), SCALE);
    const base = baseOf(TaxTypeApplicable, shares.at(-1)?.percent);
    if (value === undefined || base === undefined) {
      return undefined;
    }
    shares.push({ rateId: TaxRateRef.value, percent: (value * base) / WHOLE });
  }
  return totalOf(shares) < 0n ? undefined : shares;
}

const totalOf = (shares: readonly Share[]): bigint =>
  shares.reduce((sum, { percent }) => sum + percent, 0n);

/** The exact rate of one list as a decimal string, or nothing when it has none. */
function rateOf(
  details: readonly Detail[],
  rates: ReadonlyMap<string, number>,
): string | undefined {
  const shares = sharesOf(details, rates);
  return shares === undefined ? undefined : textOf(totalOf(shares));
}

/** The one rate of the code and what it applies to, or nothing when it has no single rate. */
function percentOf(
  code: TaxCode,
  rates: ReadonlyMap<string, number>,
): object | undefined {
  if (code.Taxable === false) {
    return { ratePercent: '0' };
  }
  const lists = [
    ['sales', code.SalesTaxRateList ?? []],
    ['purchases', code.PurchaseTaxRateList ?? []],
  ] as const;
  const used = lists.filter(([, details]) => details.length > 0);
  const percents = new Set(used.map(([, details]) => rateOf(details, rates)));
  const [percent] = percents;
  return percent === undefined || percents.size !== 1
    ? undefined
    : { ratePercent: percent, appliesTo: used.map(([use]) => use) };
}

/** The unified rate, left out when the code has no single rate. */
export function taxRateFrom(
  code: TaxCode,
  rates: ReadonlyMap<string, number>,
): Mapped<TaxRate> {
  const percent = percentOf(code, rates);
  if (percent === undefined) {
    return LEFT_OUT;
  }
  const found = TaxRate.safeParse(
    present({
      id: code.Id,
      version: code.SyncToken,
      ...timesOf(code.MetaData),
      status: code.Active ? 'active' : 'archived',
      name: code.Name,
      ...percent,
    }),
  );
  return found.data;
}
