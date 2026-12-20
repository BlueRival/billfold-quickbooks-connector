// Reads payments and bill payments.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment
// A payment used for a journal entry is read with the entry, to learn which way it goes
// (see ./owed.ts).

import { createError, err, ok } from 'billfold/connector';
import type {
  CallContext,
  HandlerOf,
  ObjectHandler,
  Result,
} from 'billfold/connector';
import type {
  BillPayment as UnifiedBillPayment,
  Payment as UnifiedPayment,
} from 'billfold';
import type { z } from 'zod';
import type { Settings } from '../options';
import { timesOf } from './map/common';
import { billPaymentFrom, paymentFrom } from './map/payment';
import { deletedOf } from './deleted';
import { CUSTOMER_SIDE, VENDOR_SIDE, owedOf } from './owed';
import type { Link, Owed, Side } from './owed';
import { listOf, readOne } from './reads';
import {
  BillPaymentQueryResponse,
  BillPaymentResponse,
  PaymentQueryResponse,
  PaymentResponse,
} from './vendor/payment';
import type { BillPayment, Payment, Txn } from './vendor/payment';

/** A record as QuickBooks sent it, with the time a list filters on. */
interface Raw<T> {
  readonly updatedAt: string;
  readonly txn: T;
}

const rawOf = <T extends Txn>(txn: T): Raw<T> => ({
  updatedAt: timesOf(txn.MetaData).updatedAt,
  txn,
});

/** How one kind of payment is read: its entity, its contact and its unified form. */
interface Kind<T extends Txn, R> {
  readonly name: string;
  readonly path: string;
  readonly side: Side;
  readonly list: z.ZodType<readonly T[]>;
  readonly one: z.ZodType<T>;
  readonly contactOf: (txn: T) => string;
  readonly map: (txn: T, owed: Owed) => R | undefined;
}

const linksOf = <T extends Txn, R>(
  txns: readonly T[],
  kind: Kind<T, R>,
): readonly Link[] =>
  txns.flatMap(txn =>
    txn.Line.flatMap(({ LinkedTxn }) =>
      LinkedTxn.filter(({ TxnType }) => TxnType === 'JournalEntry').map(
        ({ TxnId }) => ({ journalId: TxnId, contactId: kind.contactOf(txn) }),
      ),
    ),
  );

/** The unified records, or the failure to read the journal entries, or a refusal of the lot. */
async function unifiedOf<T extends Txn, R>(
  ctx: CallContext,
  [settings, kind]: readonly [Settings, Kind<T, R>],
  txns: readonly T[],
): Promise<Result<readonly R[]>> {
  const owed = await owedOf(ctx, settings, kind.side, linksOf(txns, kind));
  if (!owed.ok) {
    return owed;
  }
  const records = txns.map(txn => kind.map(txn, owed.value));
  const found = records.flatMap(record =>
    record === undefined ? [] : [record],
  );
  return found.length === records.length
    ? ok(found)
    : err(createError('response_invalid'));
}

/** The list and the read of one kind of payment. */
function handlerOf<T extends Txn, R>(
  settings: Settings,
  kind: Kind<T, R>,
): Required<Pick<ObjectHandler<R, never, never>, 'list' | 'get'>> {
  const raw = listOf(settings, [
    {
      name: kind.name,
      active: false,
      schema: kind.list.transform(txns => txns.map(rawOf)),
    },
  ]);
  return {
    list: async (ctx, query) => {
      const page = await raw(ctx, query);
      if (!page.ok) {
        return page;
      }
      const items = await unifiedOf(
        ctx,
        [settings, kind],
        page.value.items.map(({ txn }) => txn),
      );
      return items.ok ? ok({ ...page.value, items: items.value }) : items;
    },
    get: async (ctx, id) => {
      const found = await readOne(ctx, {
        settings,
        path: `${kind.path}/${encodeURIComponent(id)}`,
        operation: `${kind.path}.get`,
        schema: kind.one,
      });
      if (!found.ok) {
        return found;
      }
      const txn = found.value;
      const owed = await owedOf(ctx, settings, kind.side, linksOf([txn], kind));
      const item = owed.ok ? kind.map(txn, owed.value) : undefined;
      if (!owed.ok || item === undefined) {
        return owed.ok ? err(createError('response_invalid')) : owed;
      }
      return ok(item);
    },
  };
}

const PAYMENT: Kind<Payment, UnifiedPayment> = {
  name: 'Payment',
  path: 'payment',
  side: CUSTOMER_SIDE,
  list: PaymentQueryResponse.transform(
    ({ QueryResponse }) => QueryResponse.Payment,
  ),
  one: PaymentResponse.transform(({ Payment: txn }) => txn),
  contactOf: ({ CustomerRef }) => CustomerRef.value,
  map: paymentFrom,
};

const BILL_PAYMENT: Kind<BillPayment, UnifiedBillPayment> = {
  name: 'BillPayment',
  path: 'billpayment',
  side: VENDOR_SIDE,
  list: BillPaymentQueryResponse.transform(
    ({ QueryResponse }) => QueryResponse.BillPayment,
  ),
  one: BillPaymentResponse.transform(({ BillPayment: txn }) => txn),
  contactOf: ({ VendorRef }) => VendorRef.value,
  map: billPaymentFrom,
};

export const paymentsOf = (settings: Settings): HandlerOf<'payment'> => ({
  ...handlerOf(settings, PAYMENT),
  listDeleted: deletedOf(settings, 'Payment'),
});

export const billPaymentsOf = (
  settings: Settings,
): HandlerOf<'bill_payment'> => ({
  ...handlerOf(settings, BILL_PAYMENT),
  listDeleted: deletedOf(settings, 'BillPayment'),
});
