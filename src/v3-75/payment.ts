// Reads, creates and deletes payments and bill payments.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment
// A payment used for a journal entry is read with the entry, to learn which way it goes
// (see ./owed.ts).
// A create first reads what is left of each document, and is refused when it uses more (see
// ./left.ts).
// A bill payment pays by check from a bank account or by credit card from a credit card account
// (PayType); the account is read to choose. A check from a credit card account is accepted and
// stored, so the type is never guessed from the request.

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
import type { Body, Changeable, Writable } from './writes';
import { deletedOf } from './deleted';
import { misfitsOf } from './left';
import type { Payer } from './left';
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

/** How one kind of payment is created and deleted. */
interface Writer<T extends Txn, R> {
  readonly kind: Kind<T, R>;
  readonly deal: Deal;
  /** Where the money goes or comes from. */
  readonly source: (
    ctx: CallContext,
    settings: Settings,
    accountId: string | undefined,
  ) => Promise<Result<Body>>;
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

/**
 * Which way each journal entry goes. The sign of an amount says it, and it was compared with the
 * entry before the payment is sent.
 */
const owedIn =
  ({ allocations }: PaymentWrite): Owed =>
  ({ journalId }) =>
    allocations.some(
      ({ documentId, documentType, amount }) =>
        documentType === 'journal_entry' &&
        documentId === journalId &&
        amount < 0,
    )
      ? -1
      : 1;

/** The record to create, with where the money goes or comes from. */
async function bodyOf<T extends Txn, R>(
  ctx: CallContext,
  [settings, { deal, source }]: readonly [Settings, Writer<T, R>],
  input: PaymentWrite,
): Promise<Result<Body>> {
  const body = paymentBody(input, deal);
  if (!body.ok) {
    return body;
  }
  const account = await source(ctx, settings, input.accountId);
  return account.ok ? ok({ ...body.value, ...account.value }) : account;
}

/** Creates a payment, or refuses it before it is sent. */
async function createWith<T extends Txn, R>(
  ctx: CallContext,
  [settings, writer]: readonly [Settings, Writer<T, R>],
  { input, key }: { readonly input: PaymentWrite } & CreateOptions,
): Promise<Result<R>> {
  const body = await bodyOf(ctx, [settings, writer], input);
  if (!body.ok) {
    return body;
  }
  const payer = payerOf(settings, writer.kind, input);
  const misfits = await misfitsOf(ctx, payer, input);
  if (!misfits.ok) {
    return misfits;
  }
  const issues = misfits.value.map(({ path, message }) => ({ path, message }));
  if (misfits.value.some(({ isOver }) => !isOver)) {
    return err(createError('rejected', { reason: 'other', issues }));
  }
  const target = targetOf(settings, writer, owedIn(input));
  return issues.length > 0
    ? await refuseOver(ctx, target, [issues, key])
    : await createOne(ctx, target, { body: body.value, key });
}

/** Who pays with a new payment, and how the ones before it are read. */
const payerOf = <T extends Txn, R>(
  settings: Settings,
  kind: Kind<T, R>,
  { contactId }: PaymentWrite,
): Payer => ({
  settings,
  side: kind.side,
  contactId: contactId.slice(contactId.indexOf(':') + 1),
  name: kind.name,
  operation: `${kind.path}.create`,
  payments: kind.list.transform(txns =>
    txns.map(txn => ({ txn, contactId: kind.contactOf(txn) })),
  ),
});

const targetOf = <T extends Txn, R>(
  settings: Settings,
  { kind, deal }: Writer<T, R>,
  owed: Owed,
): Changeable<R> => ({
  settings,
  entity: kind.path,
  saved: kind.one.transform(txn => kind.map(txn, owed)),
  fields: fieldsOf(deal),
  version: kind.one.transform(({ SyncToken }) => SyncToken),
});

/** The create and the delete of one kind of payment. */
const writerOf = <T extends Txn, R>(
  settings: Settings,
  writer: Writer<T, R>,
): Required<
  Pick<ObjectHandler<R, PaymentWrite, never>, 'create' | 'delete'>
> => ({
  create: async (ctx, input, options) =>
    await createWith(ctx, [settings, writer], { input, ...options }),
  delete: async (ctx, id) =>
    await deleteOne(ctx, targetOf(settings, writer, NOTHING), { id }),
});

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
