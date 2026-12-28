// Creates, changes and deletes bank transactions. Money is written as a purchase or a deposit.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit

import type {
  BankTransaction,
  BankTransactionCreate,
  BankTransactionUpdate,
  UpdateOptions,
} from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  HandlerOf,
  Result,
} from '@billfold/server/connector';
import type { Settings } from '../options';
import { targetOf } from './bank-entities';
import { oneOf } from './bank-reads';
import type { BankEntity, Found } from './map/bank';
import {
  bankBody,
  bankIssues,
  changedHead,
  changedLines,
  entityFor,
  ROLES,
} from './map/bank-body';
import { idParts } from './map/common';
import { documentTax } from './map/document-tax';
import type { DocumentTax, Taxed } from './map/document-tax';
import { moneyAccountOf } from './money-account';
import { CUSTOMER_SIDE, heldOf, VENDOR_SIDE } from './owed';
import { safe } from './reads';
import { checkReferences } from './references';
import type { Naming } from './references';
import { taxBooks } from './tax-books';
import { changeOne, createOne, deleteOne } from './writes';
import type { Body } from './writes';

const recordIn = (saved: Result<Found>): Result<BankTransaction> =>
  saved.ok ? ok(saved.value.record) : saved;

/** The tax of the lines, which is one on sales for a deposit and one on purchases for a purchase. */
async function taxOf(
  ctx: CallContext,
  [settings, entity]: readonly [Settings, BankEntity],
  input: Taxed,
): Promise<Result<DocumentTax>> {
  const books = await taxBooks(ctx, settings, input.taxMode);
  const role = entity === 'deposit' ? 'customer' : 'vendor';
  return books.ok ? documentTax(input, role, books.value) : books;
}

const IS_REFUND =
  'Lines that are all on the account of what a contact owes make a refund. Create a refund, or a payment.';

type Written = Pick<BankTransactionCreate, 'lines' | 'direction' | 'contactId'>;

/** Refuses lines that are all on the account of what the contact owes, which would make a refund. */
async function checkRefund(
  ctx: CallContext,
  settings: Settings,
  { lines, direction, contactId }: Written,
): Promise<Result<void>> {
  const [side, role] =
    direction === 'spent'
      ? ([CUSTOMER_SIDE, 'customer'] as const)
      : ([VENDOR_SIDE, 'vendor'] as const);
  const accounts = lines.flatMap(({ accountId }) => accountId ?? []);
  if (
    idParts(contactId ?? '', [role]) === undefined ||
    accounts.length < lines.length
  ) {
    return ok(undefined);
  }
  const held = await heldOf(ctx, settings, [side, safe(accounts)]);
  if (!held.ok) {
    return held;
  }
  const issues = [{ path: 'lines', message: IS_REFUND }];
  return accounts.every(one => held.value.has(one))
    ? err(createError('rejected', { reason: 'other', issues }))
    : ok(undefined);
}

/** Refuses lines that name a record that is not there, or that would make the record a refund. */
async function checkLines(
  ctx: CallContext,
  settings: Settings,
  { named, written }: { readonly named: Naming; readonly written: Written },
): Promise<Result<void>> {
  const there = await checkReferences(ctx, [settings, ROLES], named);
  return there.ok ? await checkRefund(ctx, settings, written) : there;
}

const WRONG_ACCOUNT = 'Money cannot be received or spent through this account.';
const ACCOUNT_TYPES = ['Bank', 'Credit Card', 'Other Current Asset'];

/** The entity and the body of a new record, or why it cannot be written. */
async function newOf(
  ctx: CallContext,
  settings: Settings,
  input: BankTransactionCreate,
): Promise<Result<{ readonly entity: BankEntity; readonly body: Body }>> {
  const account = await moneyAccountOf(ctx, settings, {
    accountId: input.accountId,
    operation: 'bank.create',
    types: ACCOUNT_TYPES,
    message: WRONG_ACCOUNT,
  });
  if (!account.ok) {
    return account;
  }
  const entity = entityFor(input.direction, account.value);
  const tax = await taxOf(ctx, [settings, entity], input);
  if (!tax.ok) {
    return tax;
  }
  const body = bankBody(input, account.value, tax.value);
  if (!body.ok) {
    return body;
  }
  const checked = await checkLines(ctx, settings, {
    named: input,
    written: input,
  });
  return checked.ok ? ok({ entity, body: body.value }) : checked;
}

/** The fields of an update, or why the change cannot be written. */
async function changeOf(
  ctx: CallContext,
  settings: Settings,
  [changes, current]: readonly [BankTransactionUpdate, Found],
): Promise<Result<Body>> {
  const issues = bankIssues(changes, current);
  if (issues.length > 0) {
    return err(createError('rejected', { reason: 'other', issues }));
  }
  const { entity, record } = current;
  const { lines, taxMode = record.taxMode } = changes;
  if (lines === undefined) {
    return ok(changedHead(changes, current));
  }
  const tax = await taxOf(ctx, [settings, entity], { lines, taxMode });
  if (!tax.ok) {
    return tax;
  }
  const body = changedLines(changes, current, tax.value);
  if (!body.ok) {
    return body;
  }
  const checked = await checkLines(ctx, settings, {
    named: { lines },
    written: { ...record, lines },
  });
  return checked.ok ? ok({ TxnTaxDetail: {}, ...body.value }) : checked;
}

async function change(
  ctx: CallContext,
  settings: Settings,
  {
    id,
    changes,
    expectedVersion,
  }: {
    readonly id: string;
    readonly changes: BankTransactionUpdate;
  } & UpdateOptions,
): Promise<Result<BankTransaction>> {
  const current = await oneOf(ctx, settings, { id, operation: 'update' });
  if (!current.ok) {
    return current;
  }
  const body = await changeOf(ctx, settings, [changes, current.value]);
  if (!body.ok) {
    return body;
  }
  const { entity, inner, record } = current.value;
  return recordIn(
    await changeOne(ctx, targetOf(settings, entity), {
      id: inner,
      expectedVersion: expectedVersion ?? record.version,
      body: body.value,
    }),
  );
}

export const bankWrites = (
  settings: Settings,
): Pick<HandlerOf<'bank_transaction'>, 'create' | 'update' | 'delete'> => ({
  create: async (ctx, input, options) => {
    const made = await newOf(ctx, settings, input);
    if (!made.ok) {
      return made;
    }
    const target = targetOf(settings, made.value.entity);
    const creation = { body: made.value.body, ...options };
    return recordIn(await createOne(ctx, target, creation));
  },
  update: async (ctx, id, ...[changes, options]) =>
    await change(ctx, settings, { id, changes, ...options }),
  // The entity can hold a refund, so this also makes sure that it is none.
  delete: async (ctx, id, options) => {
    const current = await oneOf(ctx, settings, { id, operation: 'delete' });
    if (!current.ok) {
      return current;
    }
    const { entity, inner } = current.value;
    const target = targetOf(settings, entity);
    return await deleteOne(ctx, target, { id: inner, ...options });
  },
});
