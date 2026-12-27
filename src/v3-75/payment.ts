// Reads, creates and deletes payments and bill payments.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment
// A payment used for a journal entry is read with the entry, to learn which way it goes
// (see ./owed.ts).
// A create first reads what each document still owes. Sandbox, 2026-12-19: a line for more than
// that is cut to it with no error, and the rest is left unused, so such a payment is refused here.
// A bill payment pays by check from a bank account or by credit card from a credit card account
// (PayType); the account is read to choose. A check from a credit card account is accepted and
// stored, so the type is never guessed from the request.

import { toMinorUnits } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  HandlerOf,
  ObjectHandler,
  Result,
} from '@billfold/server/connector';
import type {
  BillPayment as UnifiedBillPayment,
  CreateOptions,
  Payment as UnifiedPayment,
} from '@billfold/server';
import { z } from 'zod';
import type { Settings } from '../options';
import { timesOf } from './map/common';
import type { Issue } from './map/common';
import { billPaymentFrom, paymentFrom } from './map/payment';
import {
  BILL_PAYMENT as BILL_PAYING,
  PAYMENT as PAYING,
  paymentBody,
} from './map/payment-body';
import type { Deal, PaymentWrite } from './map/payment-body';
import { AccountResponse } from './vendor/account';
import { createOne, createdBefore, deleteOne } from './writes';
import type { Body, Writable } from './writes';
import { deletedOf } from './deleted';
import { CUSTOMER_SIDE, NOTHING, VENDOR_SIDE, owedOf } from './owed';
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

/** The journal entries a payment was used for. */
const journalsOf = (txn: Txn): readonly string[] =>
  txn.Line.flatMap(({ LinkedTxn }) => LinkedTxn)
    .filter(({ TxnType }) => TxnType === 'JournalEntry')
    .map(({ TxnId }) => TxnId);

const linksOf = <T extends Txn, R>(
  txns: readonly T[],
  kind: Kind<T, R>,
): readonly Link[] =>
  txns.flatMap(txn =>
    journalsOf(txn).map(journalId => ({
      journalId,
      contactId: kind.contactOf(txn),
    })),
  );

/** The unified records, or the failure to read the journal entries, or a refusal of the lot. */
async function unifiedOf<T extends Txn, R>(
  ctx: CallContext,
  [settings, kind]: readonly [Settings, Kind<T, R>],
  txns: readonly T[],
): Promise<Result<readonly R[]>> {
  const owed = await owedOf(ctx, settings, [kind.side, linksOf(txns, kind)]);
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

async function oneOf<T extends Txn, R>(
  ctx: CallContext,
  [settings, kind]: readonly [Settings, Kind<T, R>],
  id: string,
): Promise<Result<R>> {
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
  const links = linksOf([txn], kind);
  const owed = await owedOf(ctx, settings, [kind.side, links]);
  const item = owed.ok ? kind.map(txn, owed.value) : undefined;
  if (!owed.ok || item === undefined) {
    return owed.ok ? err(createError('response_invalid')) : owed;
  }
  return ok(item);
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
    get: async (ctx, id) => await oneOf(ctx, [settings, kind], id),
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

const OVER = 'This is more than the document still owes.';

/** How one kind of payment is created and deleted. */
interface Writer<T extends Txn, R> {
  readonly kind: Kind<T, R>;
  readonly deal: Deal;
  /** The path of the document a line pays, and its balance in an answer. */
  readonly document: string;
  readonly balance: z.ZodType<number>;
  /** Where the money goes or comes from. */
  readonly source: (
    ctx: CallContext,
    settings: Settings,
    accountId: string | undefined,
  ) => Promise<Result<Body>>;
}

/** What a document still owes, in minor units. */
async function balanceOf<T extends Txn, R>(
  ctx: CallContext,
  [settings, writer]: readonly [Settings, Writer<T, R>],
  [documentId, currency, index]: readonly [
    string,
    PaymentWrite['currency'],
    number,
  ],
): Promise<Result<number>> {
  const found = await readOne(ctx, {
    settings,
    path: `${writer.document}/${encodeURIComponent(documentId)}`,
    operation: `${writer.kind.path}.create`,
    schema: writer.balance,
  });
  if (!found.ok && found.error.code === 'not_found') {
    // not_found is for the record a call addresses by id; this one is named by the input.
    const path = `allocations.${String(index)}.documentId`;
    const message = `No ${writer.document} has this id.`;
    const issues = [{ path, message }];
    return err(createError('rejected', { reason: 'other', issues }));
  }
  if (!found.ok) {
    return found;
  }
  const minor = toMinorUnits(String(found.value), currency);
  return minor.ok ? minor : err(createError('response_invalid'));
}

/** Each allocation that is more than its document still owes, after the ones before it. */
async function overOf<T extends Txn, R>(
  ctx: CallContext,
  pair: readonly [Settings, Writer<T, R>],
  { allocations, currency }: PaymentWrite,
): Promise<Result<readonly Issue[]>> {
  const left = new Map<string, number>();
  const issues: Issue[] = [];
  for (const [index, { documentId, amount }] of allocations.entries()) {
    const known = left.get(documentId);
    const balance =
      known === undefined
        ? await balanceOf(ctx, pair, [documentId, currency, index])
        : ok(known);
    if (!balance.ok) {
      return balance;
    }
    if (amount > balance.value) {
      issues.push({
        path: `allocations.${String(index)}.amount`,
        message: OVER,
      });
    }
    left.set(documentId, balance.value - amount);
  }
  return ok(issues);
}

// A refusal names the field it is about by its QuickBooks name.
const fieldsOf = (deal: Deal): ReadonlyMap<string, string> =>
  new Map([
    [deal.contactRef, 'contactId'],
    ['TxnDate', 'date'],
    ['CurrencyRef', 'currency'],
    ['ExchangeRate', 'exchangeRate'],
    ['TotalAmt', 'amount'],
    [deal.referenceRef, 'reference'],
    ['PrivateNote', 'memo'],
    ['DepositToAccountRef', 'accountId'],
    ['CheckPayment', 'accountId'],
    ['CreditCardPayment', 'accountId'],
  ]);

/**
 * Refuses a payment of more than its documents owe. A create that is sent again looks like that,
 * since its first payment lowered what they owe; then the answer is that payment.
 */
async function refuseOver<R>(
  ctx: CallContext,
  target: Writable<R>,
  [issues, key]: readonly [readonly Issue[], string | undefined],
): Promise<Result<R>> {
  const before =
    key === undefined ? ok(undefined) : await createdBefore(ctx, target, key);
  if (!before.ok) {
    return before;
  }
  return before.value === undefined
    ? err(createError('rejected', { reason: 'over_allocated', issues }))
    : ok(before.value);
}

/** Creates a payment, or refuses it before it is sent. */
async function createWith<T extends Txn, R>(
  ctx: CallContext,
  [settings, writer, target]: readonly [Settings, Writer<T, R>, Writable<R>],
  { input, key }: { readonly input: PaymentWrite } & CreateOptions,
): Promise<Result<R>> {
  const body = paymentBody(input, writer.deal);
  if (!body.ok) {
    return body;
  }
  const source = await writer.source(ctx, settings, input.accountId);
  if (!source.ok) {
    return source;
  }
  const over = await overOf(ctx, [settings, writer], input);
  if (!over.ok) {
    return over;
  }
  if (over.value.length > 0) {
    return await refuseOver(ctx, target, [over.value, key]);
  }
  return await createOne(ctx, target, {
    body: { ...body.value, ...source.value },
    key,
  });
}

/** The create and the delete of one kind of payment. */
function writerOf<T extends Txn, R>(
  settings: Settings,
  writer: Writer<T, R>,
): Required<Pick<ObjectHandler<R, PaymentWrite, never>, 'create' | 'delete'>> {
  const { kind, deal } = writer;
  // A created payment pays only invoices or bills, so it needs nothing from a journal entry.
  const target = {
    settings,
    entity: kind.path,
    saved: kind.one.transform(txn => kind.map(txn, NOTHING)),
    fields: fieldsOf(deal),
    version: kind.one.transform(({ SyncToken }) => SyncToken),
  };
  return {
    create: async (ctx, input, options) =>
      await createWith(ctx, [settings, writer, target], { input, ...options }),
    delete: async (ctx, id) => await deleteOne(ctx, target, { id }),
  };
}

const NO_ACCOUNT = 'A bill payment names the account the money comes from.';

/** A check from a bank account, or a credit card payment from a credit card account. */
async function payFrom(
  ctx: CallContext,
  settings: Settings,
  accountId: string | undefined,
): Promise<Result<Body>> {
  if (accountId === undefined) {
    const issues = [{ path: 'accountId', message: NO_ACCOUNT }];
    return err(createError('validation_failed', { issues }));
  }
  const type = await readOne(ctx, {
    settings,
    path: `account/${encodeURIComponent(accountId)}`,
    operation: 'billpayment.create',
    schema: AccountResponse.transform(({ Account }) => Account.AccountType),
  });
  if (!type.ok) {
    return type;
  }
  const account = { value: accountId };
  return ok(
    type.value === 'Credit Card'
      ? { PayType: 'CreditCard', CreditCardPayment: { CCAccountRef: account } }
      : { PayType: 'Check', CheckPayment: { BankAccountRef: account } },
  );
}

const PAYMENT_WRITER: Writer<Payment, UnifiedPayment> = {
  kind: PAYMENT,
  deal: PAYING,
  document: 'invoice',
  balance: z
    .object({ Invoice: z.object({ Balance: z.number() }) })
    .transform(({ Invoice }) => Invoice.Balance),
  source: async (_ctx, _settings, accountId) =>
    await Promise.resolve(
      ok(
        accountId === undefined
          ? {}
          : { DepositToAccountRef: { value: accountId } },
      ),
    ),
};

const BILL_PAYMENT_WRITER: Writer<BillPayment, UnifiedBillPayment> = {
  kind: BILL_PAYMENT,
  deal: BILL_PAYING,
  document: 'bill',
  balance: z
    .object({ Bill: z.object({ Balance: z.number() }) })
    .transform(({ Bill }) => Bill.Balance),
  source: payFrom,
};

export const paymentsOf = (settings: Settings): HandlerOf<'payment'> => ({
  ...handlerOf(settings, PAYMENT),
  ...writerOf(settings, PAYMENT_WRITER),
  listDeleted: deletedOf(settings, 'Payment'),
});

export const billPaymentsOf = (
  settings: Settings,
): HandlerOf<'bill_payment'> => ({
  ...handlerOf(settings, BILL_PAYMENT),
  ...writerOf(settings, BILL_PAYMENT_WRITER),
  listDeleted: deletedOf(settings, 'BillPayment'),
});
