// The tax inside amounts that include it.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// Calls to sandbox companies in Canada and the UK, 2026-12-26, with GlobalTaxCalculation TaxInclusive:
// - Amount is always without tax. QuickBooks adds the tax to it, and rounds: 9.99 with 20 percent in
//   it was saved as 8.33 and 1.67, which is 10.00. TotalTax alone does not change that.
// - A TaxLine for every rate of every code is kept as it is given, also when it is not what
//   QuickBooks works out (a tax of 21 on 100 at 20 percent), as long as TotalTax is given too.
//   One missing is fault 6000.
// So the tax of a code is what its lines include less what they are without it, and the total of the
// document is the sum of the amounts that were given.

import type { Share } from './tax';
import { WHOLE } from './tax';

/** A line with its amount, tax included, in minor units, and the rates of its tax code. */
export interface GrossLine {
  readonly code: string | undefined;
  readonly gross: number;
  readonly shares: readonly Share[];
}

/** The tax of one rate, and the amount it is on, in minor units. */
export interface RateTax {
  readonly rateId: string;
  readonly tax: number;
  readonly net: number;
}

/** The whole number nearest to the quotient. A half goes away from zero. The divisor is above zero. */
function nearest(value: bigint, divisor: bigint): bigint {
  const half = value < 0n ? -divisor : divisor;
  return (value * 2n + half) / (divisor * 2n);
}

const sumOf = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0);

/** The amount of a line without its tax. */
export function netOf({ gross, shares }: GrossLine): number {
  const percent = shares.reduce((sum, share) => sum + share.percent, 0n);
  return Number(nearest(BigInt(gross) * WHOLE, WHOLE + percent));
}

/** The tax of the lines of one code, split between its rates. The last one takes what rounding leaves. */
function codeTaxes(lines: readonly GrossLine[]): readonly RateTax[] {
  const [shares = []] = lines.map(line => line.shares);
  const net = sumOf(lines.map(netOf));
  let left = sumOf(lines.map(({ gross }) => gross)) - net;
  return shares.map(({ rateId, percent }, index) => {
    const isLast = index === shares.length - 1;
    const tax = isLast ? left : Number(nearest(BigInt(net) * percent, WHOLE));
    left -= tax;
    return { rateId, tax, net };
  });
}

/** The same values in groups, each with its key, in the order in which the keys come. */
function groupsOf<T, K>(
  values: readonly T[],
  keyOf: (value: T) => K,
): readonly (readonly [K, readonly T[]])[] {
  const keys = [...new Set(values.map(keyOf))];
  return keys.map(key => [key, values.filter(one => keyOf(one) === key)]);
}

/** The tax of each rate of the document. Codes that share a rate are added up. */
export function rateTaxes(lines: readonly GrossLine[]): readonly RateTax[] {
  const taxes = groupsOf(lines, ({ code }) => code).flatMap(([, same]) =>
    codeTaxes(same),
  );
  return groupsOf(taxes, ({ rateId }) => rateId).map(([rateId, same]) => ({
    rateId,
    tax: sumOf(same.map(({ tax }) => tax)),
    net: sumOf(same.map(({ net }) => net)),
  }));
}
