// What the mappings of all QuickBooks transactions share.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// and settled in the sandbox on 2026-12-20: a void keeps the record, sets its total to 0 and writes
// "Voided" before the private note, on documents and payments alike. That is the only sign of a void.

import { CurrencyCode, toMinorUnits } from 'billfold';
import { present, utc } from './common';
import type { Kind } from './tracking';

export interface Named {
  readonly value: string;
}
export type Ref = Named | undefined;

/** A tracking reference before the unified check. */
export interface Tracking {
  readonly categoryId: string;
  readonly optionId: string;
}

/** An amount in minor units, or nothing when the currency cannot hold it. */
export type Money = (value: number | undefined) => number | undefined;

export function moneyIn(currency: string): Money {
  const code = CurrencyCode.safeParse(currency);
  return value => {
    if (!code.success || value === undefined) {
      return undefined;
    }
    const amount = toMinorUnits(String(value), code.data);
    return amount.ok ? amount.value : undefined;
  };
}

export const trackingOf = (kind: Kind, ref: Ref): readonly Tracking[] =>
  ref === undefined
    ? []
    : [{ categoryId: kind, optionId: `${kind}:${ref.value}` }];

/** The parts of a transaction that show a void. */
interface Voidable {
  readonly TotalAmt: number;
  readonly PrivateNote?: string | undefined;
}

const VOIDED = /^Voided(?: - )?/;

/** What is left of the note of a voided record, or nothing when the record is not void. */
export function voidedNote(txn: Voidable): string | undefined {
  const note = txn.PrivateNote ?? '';
  return txn.TotalAmt === 0 && VOIDED.test(note)
    ? note.replace(VOIDED, '')
    : undefined;
}

/** The note as it was written, without what a void put before it. */
export function memoOf(
  txn: Voidable,
  voided: string | undefined,
): string | undefined {
  const memo = voided ?? txn.PrivateNote;
  return memo === '' ? undefined : memo;
}

/** The parts of a transaction that every record has. */
interface Recorded {
  readonly Id: string;
  readonly SyncToken: string;
  readonly MetaData: {
    readonly CreateTime: string;
    readonly LastUpdatedTime: string;
  };
}

export const recordOf = (txn: Recorded): object =>
  present({
    id: txn.Id,
    version: txn.SyncToken,
    createdAt: utc(txn.MetaData.CreateTime),
    updatedAt: utc(txn.MetaData.LastUpdatedTime),
  });

export const customer = (ref: Named): string => `customer:${ref.value}`;
export const vendor = (ref: Named): string => `vendor:${ref.value}`;
