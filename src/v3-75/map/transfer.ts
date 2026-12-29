// Transfer and CreditCardPayment to the unified transfer, and the unified transfer to a Transfer.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/transfer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditcardpayment
//   ("It is essentially a more limited Transfer form")
// Sandbox companies in the US and Canada, 2026-12-28:
// - Amount is in the currency of the transaction. Between accounts with different currencies that is always
//   the foreign one, also when the money leaves the account in the home currency.
// - The record does not say the currency of either account, so the accounts are read.
// - ExchangeRate is home currency per unit of the currency of the transaction.
// - Neither can be voided, so every one is posted.

import { fromMinorUnits, Transfer as UnifiedTransfer } from '@billfold/server';
import type { CurrencyCode, TransferUpdate } from '@billfold/server';
import type { Result } from '@billfold/server/connector';
import { ok } from '@billfold/server/connector';
import type { CardPayment, Transfer } from '../vendor/transfer';
import type { Body } from '../writes';
import { decimal, present, timesOf } from './common';
import { moneyIn } from './txn';

/** The entities that move money between two accounts, each with the prefix of its ids. */
export const MOVES = ['transfer', 'creditcardpayment'] as const;
export type Move = (typeof MOVES)[number];

/** A transfer as QuickBooks has it, whichever entity it is. */
export interface Moved {
  readonly entity: Move;
  readonly id: string;
  readonly version: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly from: string;
  readonly to: string;
  readonly date: string;
  readonly amount: number;
  /** The currency of `amount`. */
  readonly currency: string;
  /** Only in a company with several currencies. */
  readonly rate: number | undefined;
  readonly reference: string | undefined;
  readonly memo: string | undefined;
}

const textOf = (value: string | undefined): string | undefined =>
  value === '' ? undefined : value;

const sharedOf = (txn: Transfer | CardPayment) => ({
  id: txn.Id,
  version: txn.SyncToken,
  ...timesOf(txn.MetaData),
  date: txn.TxnDate,
  amount: txn.Amount,
  currency: txn.CurrencyRef.value,
  rate: txn.ExchangeRate,
  memo: textOf(txn.PrivateNote),
});

export const movedFrom = (txn: Transfer): Moved => ({
  ...sharedOf(txn),
  entity: 'transfer',
  from: txn.FromAccountRef.value,
  to: txn.ToAccountRef.value,
  reference: undefined,
});

export const cardPaymentFrom = (txn: CardPayment): Moved => ({
  ...sharedOf(txn),
  entity: 'creditcardpayment',
  from: txn.BankAccountRef.value,
  to: txn.CreditCardAccountRef.value,
  reference: textOf(txn.CheckNum),
});

/** The currency of each account, by its id. */
export type Currencies = ReadonlyMap<string, string>;

const PLAIN = /^(\d+)(?:\.(\d+))?$/;

/** A number as whole units and how many of its digits are decimals. */
function digitsOf(
  value: number,
): { readonly units: bigint; readonly scale: number } | undefined {
  const [, whole, decimals = ''] = PLAIN.exec(String(value)) ?? [];
  return whole === undefined
    ? undefined
    : { units: BigInt(whole + decimals), scale: decimals.length };
}

/** An amount at a rate, in minor units of the home currency, rounded half up. */
function atRate({ amount, rate = 1 }: Moved, home: string): number | undefined {
  const [value, factor] = [digitsOf(amount), digitsOf(rate)];
  const one = moneyIn(home)(1);
  if (value === undefined || factor === undefined || one === undefined) {
    return undefined;
  }
  const divisor = 10n ** BigInt(value.scale + factor.scale);
  const product = value.units * factor.units * BigInt(one);
  return Number((product * 2n + divisor) / (divisor * 2n));
}

/** What left the one account and came into the other, or nothing when the currencies do not fit. */
function amountsOf(moved: Moved, currencies: Currencies): object | undefined {
  const { currency, rate } = moved;
  const [from, to] = [moved.from, moved.to].map(id =>
    rate === undefined ? currency : currencies.get(id),
  );
  const amount = moneyIn(currency)(moved.amount);
  const exchangeRate = decimal(rate);
  if (from === currency && to === currency) {
    return { amount, currency, exchangeRate };
  }
  if (from === currency && to !== undefined) {
    const received = { amount: atRate(moved, to), currency: to };
    return { amount, currency, exchangeRate, received };
  }
  return to === currency && from !== undefined
    ? {
        amount: atRate(moved, from),
        currency: from,
        exchangeRate: '1',
        received: { amount, currency },
      }
    : undefined;
}

/** The unified transfer, or nothing when the record does not fit the unified model. */
export function transferFrom(
  moved: Moved,
  currencies: Currencies,
): UnifiedTransfer | undefined {
  const { entity, id, from, to, version, createdAt, updatedAt } = moved;
  return UnifiedTransfer.safeParse(
    present({
      id: `${entity}:${id}`,
      version,
      createdAt,
      updatedAt,
      status: 'posted',
      fromAccountId: from,
      toAccountId: to,
      date: moved.date,
      reference: moved.reference,
      memo: moved.memo,
      ...amountsOf(moved, currencies),
    }),
  ).data;
}

/** The names that the two entities have for the same fields. */
const NAMES = {
  transfer: { from: 'FromAccountRef', to: 'ToAccountRef', memo: 'PrivateNote' },
  creditcardpayment: {
    from: 'BankAccountRef',
    to: 'CreditCardAccountRef',
    memo: 'Memo',
  },
} as const;

/** The accounts and the amount, which every write has to name (fault 2020). */
interface Kept {
  readonly entity: Move;
  readonly from: string;
  readonly to: string;
  readonly amount: number;
  /** The currency of the account that the money leaves. */
  readonly currency: CurrencyCode;
}

/** The fields to write: those that are given, and those that every write has to name. */
export function transferBody(input: TransferUpdate, kept: Kept): Result<Body> {
  const names = NAMES[kept.entity];
  const { amount, date, exchangeRate, memo } = input;
  const given =
    amount === undefined
      ? ok(String(kept.amount))
      : fromMinorUnits(amount, kept.currency);
  if (!given.ok) {
    return given;
  }
  return ok({
    [names.from]: { value: input.fromAccountId ?? kept.from },
    [names.to]: { value: input.toAccountId ?? kept.to },
    Amount: Number(given.value),
    ...(date === undefined ? {} : { TxnDate: date }),
    ...(exchangeRate === undefined
      ? {}
      : { ExchangeRate: Number(exchangeRate) }),
    ...(memo === undefined ? {} : { [names.memo]: memo }),
  });
}
