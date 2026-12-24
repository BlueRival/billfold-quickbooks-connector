// TaxCode to the unified tax rate.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxcode
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxrate
// A line names a TaxCode, so the unified tax rate is the code, and its rate is the sum of the
// RateValue of each TaxRate it names. Only rates charged on the amount (TaxOnAmount) are added:
// the pages do not say how TaxOnAmountPlusTax and TaxOnTax compound, so a code with one is left
// out. So is a code whose sales and purchase rates differ, one with no rate, and one naming a rate
// that has no value. A UK reverse charge code holds a rate and its opposite, which add up to 0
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
function scaled(value: number, scale: number): bigint | undefined {
  const [, sign = '', whole, fraction = ''] = DIGITS.exec(String(value)) ?? [];
  return whole === undefined || fraction.length > scale
    ? undefined
    : BigInt(sign + whole + fraction.padEnd(scale, '0'));
}

const SCALE = 10;

/**
 * The exact sum of the values as a decimal string, or nothing when one is missing or not plain, or
 * when the sum is below zero.
 */
function sumOf(values: readonly (number | undefined)[]): string | undefined {
  const parts = values.map(value =>
    value === undefined ? undefined : scaled(value, SCALE),
  );
  let total = 0n;
  for (const part of parts) {
    if (part === undefined) {
      return undefined;
    }
    total += part;
  }
  if (total < 0n) {
    return undefined;
  }
  const digits = total.toString().padStart(SCALE + 1, '0');
  const point = digits.length - SCALE;
  const fraction = digits.slice(point).replace(/0+$/, '');
  return fraction === ''
    ? digits.slice(0, point)
    : `${digits.slice(0, point)}.${fraction}`;
}

/** The rate of one list, or nothing when a rate is unknown or is not charged on the amount. */
function rateOf(
  details: readonly Detail[],
  rates: ReadonlyMap<string, number>,
): string | undefined {
  const values = details.map(({ TaxRateRef, TaxTypeApplicable }) =>
    TaxTypeApplicable === 'TaxOnAmount'
      ? rates.get(TaxRateRef.value)
      : undefined,
  );
  return sumOf(values);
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
