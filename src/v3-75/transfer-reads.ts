// Reads transfers between two accounts of the company, with the currencies of the accounts.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/transfer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditcardpayment
// Sandbox companies in the US and Canada, 2026-12-28: transfer/<id> also answers an invoice, a purchase and a
// credit card payment as if each were a transfer, and a change sent there turns a credit card payment into
// one. A query finds transfers only, so one record is read by a query.

import type { Transfer } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { CallContext, Result } from '@billfold/server/connector';
import type { z } from 'zod';
import type { Settings } from '../options';
import { idParts } from './map/common';
import {
  cardPaymentFrom,
  movedFrom,
  MOVES,
  transferFrom,
} from './map/transfer';
import type { Currencies, Move, Moved } from './map/transfer';
import { byIds, isSafe, safe } from './reads';
import { AccountQueryResponse } from './vendor/account';
import {
  CardPaymentQueryResponse,
  CardPaymentResponse,
  TransferQueryResponse,
  TransferResponse,
} from './vendor/transfer';

/** How one entity is read. */
interface Reads {
  /** Its name in the query language and the change feed. */
  readonly name: string;
  readonly list: z.ZodType<readonly Moved[]>;
  readonly saved: z.ZodType<Moved>;
}

export const READS: Readonly<Record<Move, Reads>> = {
  transfer: {
    name: 'Transfer',
    list: TransferQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.Transfer.map(movedFrom),
    ),
    saved: TransferResponse.transform(one => movedFrom(one.Transfer)),
  },
  creditcardpayment: {
    name: 'CreditCardPaymentTxn',
    list: CardPaymentQueryResponse.transform(({ QueryResponse }) =>
      QueryResponse.CreditCardPaymentTxn.map(cardPaymentFrom),
    ),
    saved: CardPaymentResponse.transform(one =>
      cardPaymentFrom(one.CreditCardPaymentTxn),
    ),
  },
};

const ACCOUNTS = AccountQueryResponse.transform(
  ({ QueryResponse }) => QueryResponse.Account,
);

/** The currency of each of these accounts, archived ones too. */
export async function currenciesOf(
  ctx: CallContext,
  settings: Settings,
  accountIds: readonly string[],
): Promise<Result<Currencies>> {
  const ids = safe(accountIds);
  const asked = { entity: 'Account', ids, schema: ACCOUNTS, inactive: true };
  const found = await byIds(ctx, settings, asked);
  return found.ok
    ? ok(
        new Map(
          found.value.flatMap(({ Id, CurrencyRef }) =>
            CurrencyRef === undefined ? [] : [[Id, CurrencyRef.value] as const],
          ),
        ),
      )
    : found;
}

/** The accounts of the records whose currencies have to be read: none in a company with one currency. */
export const accountsOf = (records: readonly Moved[]): readonly string[] =>
  records.flatMap(({ rate, from, to }) =>
    rate === undefined ? [] : [from, to],
  );

export const unified = (
  moved: Moved,
  currencies: Currencies,
): Result<Transfer> => {
  const record = transferFrom(moved, currencies);
  return record === undefined
    ? err(createError('response_invalid'))
    : ok(record);
};

/** Reads the record that an id names. */
export async function movedAt(
  ctx: CallContext,
  settings: Settings,
  id: string,
): Promise<Result<Moved>> {
  const parts = idParts(id, MOVES);
  if (parts === undefined || !isSafe(parts.id)) {
    return err(createError('not_found'));
  }
  const { name: entity, list: schema } = READS[parts.prefix];
  const found = await byIds(ctx, settings, { entity, ids: [parts.id], schema });
  const [moved] = found.ok ? found.value : [];
  if (moved !== undefined) {
    return ok(moved);
  }
  return found.ok ? err(createError('not_found')) : found;
}

/** A record with the currencies of its accounts. */
export interface Held {
  readonly moved: Moved;
  readonly currencies: Currencies;
}

/** Reads the record that an id names, and the currencies of its accounts and of these others. */
export async function heldAt(
  ctx: CallContext,
  settings: Settings,
  [id, others]: readonly [string, readonly string[]],
): Promise<Result<Held>> {
  const moved = await movedAt(ctx, settings, id);
  if (!moved.ok) {
    return moved;
  }
  const own = accountsOf([moved.value]);
  const accounts = own.length === 0 ? [] : [...own, ...others];
  const currencies = await currenciesOf(ctx, settings, accounts);
  return currencies.ok
    ? ok({ moved: moved.value, currencies: currencies.value })
    : currencies;
}
