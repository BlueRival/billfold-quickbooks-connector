// What every mapping from QuickBooks needs.

import { CountryCode } from 'billfold';

/** A time with an offset, as the same instant in UTC. */
export const utc = (time: string): string => new Date(time).toISOString();

/** The same fields without those that have no value, since an optional field is left out. */
export const present = (fields: object): object =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );

/** The country code, when the value is a code of two letters. */
export function countryFrom(country: string | undefined): object {
  const code = CountryCode.safeParse(country);
  return code.success ? { countryCode: code.data } : {};
}

/** A number from QuickBooks as a decimal string. One too large for plain notation fails the unified check. */
export const decimal = (value: number | undefined): string | undefined =>
  value === undefined ? undefined : String(value);
