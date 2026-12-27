// Reads the amounts of a report. Settled in the sandbox on 2026-12-20: an amount is a decimal
// string in the currency of the report header, empty for nothing, and can come without its leading
// zero, as ".50" or "-.50".

import { CurrencyCode, toMinorUnits } from '@billfold/server';
import { ok } from '@billfold/server/connector';
import type { Result } from '@billfold/server/connector';
import type { Report } from '../vendor/report';

/** Minor units of an amount; an empty amount is zero. */
export function minorOf(text: string, currency: CurrencyCode): Result<number> {
  return text === ''
    ? ok(0)
    : toMinorUnits(text.replace(/^(?<sign>-?)\./, '$<sign>0.'), currency);
}

/** The currency of the report, or nothing when it is not a currency code. */
export const currencyOf = (report: Report): CurrencyCode | undefined =>
  CurrencyCode.safeParse(report.Header.Currency).data;
