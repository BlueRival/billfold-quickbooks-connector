// What every mapping from QuickBooks needs.

import { CountryCode } from '@billfold/server';
import type { BillfoldError, RecordStatus } from '@billfold/server';
import type { MetaData } from '../vendor/metadata';

/** Marks a record of a kind that has no unified equivalent. Lists leave it out; a read answers not_found. */
export const LEFT_OUT = 'left_out';

/** A mapped record, a record left out, or nothing when a value of the record cannot be mapped. */
export type Mapped<R> = R | typeof LEFT_OUT | undefined;

/** One thing wrong with a record to write. */
export type Issue = NonNullable<BillfoldError['issues']>[number];

/** The given id names a record of another connection, or of another kind. */
export const NOT_OURS = 'This id did not come from this connection.';

/** What is wrong with a new name. QuickBooks reads a colon as the end of the name of a parent. */
export const nameIssues = (name = ''): readonly Issue[] =>
  /[:\t\n\r]/u.test(name)
    ? [
        {
          path: 'name',
          message: 'A name cannot have a colon, a tab or a line break.',
        },
      ]
    : [];

/** A time with an offset, as the same instant in UTC. */
export const utc = (time: string): string => new Date(time).toISOString();

/** When a record was made and last changed. One just made has not changed since. */
export const timesOf = ({ CreateTime, LastUpdatedTime }: MetaData) => ({
  createdAt: utc(CreateTime),
  updatedAt: utc(LastUpdatedTime ?? CreateTime),
});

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

/**
 * The prefix and the QuickBooks id that a composed id such as `vendor:58` names, or nothing when
 * the id is not one of these prefixes, a colon and a non-empty id.
 */
export function idParts<P extends string>(
  id: string,
  prefixes: readonly P[],
): { readonly prefix: P; readonly id: string } | undefined {
  const [prefix, inner, ...rest] = id.split(':');
  const found = prefixes.find(one => one === prefix);
  return found === undefined ||
    inner === undefined ||
    inner === '' ||
    rest.length > 0
    ? undefined
    : { prefix: found, id: inner };
}

/**
 * A status as a sparse update writes it: archived is Active false. QuickBooks deletes no list
 * record; it makes it inactive (the Account, Customer and Vendor pages).
 */
export const activeOf = (
  status: RecordStatus | undefined,
): Readonly<Record<string, boolean>> =>
  status === undefined ? {} : { Active: status === 'active' };
