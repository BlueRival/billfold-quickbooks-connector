// Creates and deletes refunds.
// Written from https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions.
// US sandbox, 2026-12-27:
// - A refund is two records: the money, and the payment that ties it to what it pays back (see
//   ./map/repaid.ts). The money is written first. When the tie is refused, the money is deleted.
// - Tying it to a payment that was left unused is a sparse update of that payment with all its lines.
// - Deleting the money empties the payment of 0 that tied it, and leaves it there. So that payment
//   is deleted first.

import { fromMinorUnits } from '@billfold/server';
import type { CreateOptions } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type {
  CallContext,
  ObjectHandler,
  Result,
} from '@billfold/server/connector';
import { z } from 'zod';
import type { Settings } from '../options';
import { NOT_OURS, idParts } from './map/common';
import { lineOf } from './map/refund-body';
import type { Money } from './map/refund-body';
import type { Candidate } from './map/refund';
import { readOne } from './reads';
import { queryOf } from './request';
import { creditOf, fits, refused, refusedOver } from './refund-credit';
import type { Asked, Credit, RefundWrite } from './refund-credit';
import { oneOf, tiesOf } from './refund-reads';
import type { RefundKind } from './refund-reads';
import { AccountQueryResponse, AccountResponse } from './vendor/account';
import type { Txn as Payment } from './vendor/payment';
import { createOne, createdBefore, deleteOne, updateAt } from './writes';
import type { Body, Changeable } from './writes';

/** How one kind of refund is written. */
export interface RefundWriter<R> {
  readonly kind: RefundKind<R>;
  readonly role: 'customer' | 'vendor';
  /** The types of account the money leaves or goes into. */
  readonly accountTypes: readonly string[];
  readonly money: (money: Money) => Body;
  /** The path of the payment that ties it, and its body. */
  readonly tiePath: string;
  readonly tie: (money: Money, lines: readonly Body[]) => Body;
  /** How the line of that payment names the refund. */
  readonly txnType: string;
}

type At<R> = readonly [Settings, RefundWriter<R>];

const WRONG_ACCOUNT = 'Money of this refund cannot go through this account.';
const NO_ACCOUNT = 'A refund names the account of its money.';
const NOT_TIED = 'The refund could not be used for this record.';

// A refusal names the field it is about by its QuickBooks name.
const FIELDS: ReadonlyMap<string, string> = new Map([
  ['TxnDate', 'date'],
  ['CurrencyRef', 'currency'],
  ['ExchangeRate', 'exchangeRate'],
  ['DocNumber', 'reference'],
  ['CheckNum', 'reference'],
  ['PrivateNote', 'memo'],
  ['AccountRef', 'accountId'],
  ['DepositToAccountRef', 'accountId'],
]);

const Version = z.object({ SyncToken: z.string().min(1) });
const versionIn = (name: string): z.ZodType<string> =>
  z
    .record(z.string(), z.json())
    .transform(answer => answer[name])
    .pipe(Version)
    .transform(({ SyncToken }) => SyncToken);

const targetOf = <R>([settings, { kind }]: At<R>): Changeable<Candidate> => ({
  settings,
  entity: kind.path,
  saved: kind.one,
  fields: FIELDS,
  version: versionIn(kind.name),
});

/** The account the money leaves or goes into, with its type. */
async function accountOf<R>(
  ctx: CallContext,
  [settings, { kind, accountTypes }]: At<R>,
  { accountId }: RefundWrite,
): Promise<Result<Money['account']>> {
  if (accountId === undefined) {
    const issues = [{ path: 'accountId', message: NO_ACCOUNT }];
    return err(createError('validation_failed', { issues }));
  }
  const found = await readOne(ctx, {
    settings,
    path: `account/${encodeURIComponent(accountId)}`,
    operation: `${kind.path}.create`,
    schema: AccountResponse.transform(({ Account }) => Account.AccountType),
  });
  const issues = [{ path: 'accountId', message: WRONG_ACCOUNT }];
  if (!found.ok) {
    return found.error.code === 'not_found' ? refused(issues) : found;
  }
  return accountTypes.includes(found.value)
    ? ok({ id: accountId, type: found.value })
    : err(createError('rejected', { reason: 'account_not_allowed', issues }));
}

const ACCOUNTS = AccountQueryResponse.transform(
  ({ QueryResponse }) => QueryResponse.Account,
);

/**
 * The account a credit is on. Where the credit does not say, it is the first one of the type in
 * its currency, which QuickBooks uses for each record that names none.
 */
async function heldOn<R>(
  ctx: CallContext,
  [settings, { kind }]: At<R>,
  { accountId, currency }: Credit,
): Promise<Result<string>> {
  if (accountId !== undefined) {
    return ok(accountId);
  }
  const statement = `select * from Account where AccountType = '${kind.side.accountType}' maxresults 1000`;
  const request = queryOf(settings, ctx, statement);
  const found = await ctx.http.json(request, ACCOUNTS);
  if (!found.ok) {
    return found;
  }
  const [first] = found.value.value
    .filter(({ CurrencyRef }) => (CurrencyRef?.value ?? currency) === currency)
    .map(({ Id }) => Id)
    .toSorted((one, other) => Number(one) - Number(other));
  return first === undefined ? err(createError('response_invalid')) : ok(first);
}

/** A refund that was checked: what QuickBooks needs of it, and what it pays back. */
interface Checked {
  readonly money: Money;
  readonly credit: Credit;
  readonly documentId: string;
}

/** The contact, the amount and the credit that the input names, or why it cannot be a refund. */
function askedOf<R>(
  [, { kind, role }]: At<R>,
  input: RefundWrite,
): Result<Asked & { readonly amount: number }> {
  const contact = idParts(input.contactId, [role]);
  // Core lets through exactly one allocation.
  const [allocation] = input.allocations;
  if (contact === undefined || allocation === undefined) {
    const issues = [{ path: 'contactId', message: NOT_OURS }];
    return err(createError('validation_failed', { issues }));
  }
  const amount = fromMinorUnits(input.amount, input.currency);
  return amount.ok
    ? ok({
        allocation,
        contactId: contact.id,
        currency: input.currency,
        operation: `${kind.path}.create`,
        amount: Number(amount.value),
      })
    : amount;
}

async function checkedOf<R>(
  ctx: CallContext,
  at: At<R>,
  input: RefundWrite,
): Promise<Result<Checked>> {
  const asked = askedOf(at, input);
  if (!asked.ok) {
    return asked;
  }
  const { amount, contactId, allocation } = asked.value;
  const credit = await creditOf(ctx, at[0], asked.value);
  if (!credit.ok) {
    return credit;
  }
  const account = await accountOf(ctx, at, input);
  if (!account.ok) {
    return account;
  }
  const held = await heldOn(ctx, at, credit.value);
  if (!held.ok) {
    return held;
  }
  const head = { input, amount, contactId };
  return ok({
    money: { ...head, heldOn: held.value, account: account.value },
    credit: credit.value,
    documentId: allocation.documentId,
  });
}

const ANY = z.looseObject({});

/** Ties the refund to what it pays back. */
async function tieTo<R>(
  ctx: CallContext,
  [settings, { tie, tiePath, txnType }]: At<R>,
  [id, { money, credit, documentId }]: readonly [string, Checked],
): Promise<Result<object>> {
  const line = lineOf(money.amount, [txnType, id]);
  const target = { settings, entity: tiePath, saved: ANY, fields: new Map() };
  const { payment, txnType: creditType } = credit;
  if (payment !== undefined) {
    const before = payment.lines.map(({ Amount, LinkedTxn }) => ({
      Amount,
      LinkedTxn: LinkedTxn.map(link => ({ ...link })),
    }));
    return await updateAt(ctx, target, {
      id: documentId,
      syncToken: payment.syncToken,
      body: {
        CustomerRef: { value: money.contactId },
        Line: [...before, line],
      },
    });
  }
  const lines = [line, lineOf(money.amount, [creditType ?? '', documentId])];
  return await createOne(ctx, target, { body: tie(money, lines) });
}

/** Deletes the money of a refund that could not be tied, and answers why it could not. */
async function undone<R>(
  ctx: CallContext,
  at: At<R>,
  [id, failure]: readonly [string, Result<object>],
): Promise<Result<never>> {
  await deleteOne(ctx, targetOf(at), { id });
  const issues = [{ path: 'allocations.0.documentId', message: NOT_TIED }];
  return failure.ok || failure.error.code === 'not_found'
    ? refused(issues)
    : failure;
}

/** Ties a refund whose money is there, unless it was tied before, and answers it as it is then. */
async function finished<R extends { readonly unallocated: number }>(
  ctx: CallContext,
  at: At<R>,
  [id, checked, key]: readonly [string, Checked, string | undefined],
): Promise<Result<R>> {
  const [settings, { kind }] = at;
  const asked = { id, operation: `${kind.path}.create` };
  // Only a create that has a key can have come before.
  if (key !== undefined) {
    const there = await oneOf(ctx, [settings, kind], asked);
    if (!there.ok || there.value.unallocated === 0) {
      return there;
    }
  }
  if (!fits(checked.money.input, checked.credit)) {
    return await undone(ctx, at, [id, refusedOver()]);
  }
  const tied = await tieTo(ctx, at, [id, checked]);
  if (!tied.ok) {
    // The same create can be sent again with its key, and then goes on from here.
    return key !== undefined && tied.error.retryable
      ? tied
      : await undone(ctx, at, [id, tied]);
  }
  return await oneOf(ctx, [settings, kind], asked);
}

/** Creates a refund, or refuses it before it is sent. */
async function createWith<R extends { readonly unallocated: number }>(
  ctx: CallContext,
  at: At<R>,
  { input, key }: { readonly input: RefundWrite } & CreateOptions,
): Promise<Result<R>> {
  const checked = await checkedOf(ctx, at, input);
  if (!checked.ok) {
    return checked;
  }
  const [, { money }] = at;
  const target = targetOf(at);
  if (fits(input, checked.value.credit)) {
    const body = money(checked.value.money);
    const saved = await createOne(ctx, target, { body, key });
    return saved.ok
      ? await finished(ctx, at, [saved.value.txn.Id, checked.value, key])
      : saved;
  }
  // A create that is sent again looks like too much, since its first refund lowered what is left.
  const before =
    key === undefined ? ok(undefined) : await createdBefore(ctx, target, key);
  if (!before.ok) {
    return before;
  }
  return before.value === undefined
    ? refusedOver()
    : await finished(ctx, at, [before.value.txn.Id, checked.value, key]);
}

/** Whether a payment does nothing but tie this one refund to credits. */
const tiesOnly =
  <R>({ ties }: RefundKind<R>, id: string) =>
  (txn: Payment): boolean => {
    const repaid = ties.repaid(txn);
    return (
      txn.TotalAmt === 0 &&
      repaid.length > 0 &&
      repaid.every(({ refundId }) => refundId === id) &&
      txn.Line.length === repaid.length + 1
    );
  };

/** Deletes the payments that do nothing but tie this refund. */
async function untied<R>(
  ctx: CallContext,
  [settings, { kind, tiePath }]: At<R>,
  [id, contactId]: readonly [string, string],
): Promise<Result<void>> {
  const ties = await tiesOf(ctx, settings, [kind, [contactId]]);
  if (!ties.ok) {
    return ties;
  }
  const version = versionIn(kind.ties.entity);
  const tie = { settings, entity: tiePath, version };
  for (const { Id } of ties.value.filter(tiesOnly(kind, id))) {
    const deleted = await deleteOne(ctx, tie, { id: Id });
    if (!deleted.ok) {
      return deleted;
    }
  }
  return ok(undefined);
}

async function deleteWith<R extends { readonly contactId: string }>(
  ctx: CallContext,
  at: At<R>,
  id: string,
): Promise<Result<void>> {
  const [settings, { kind }] = at;
  const operation = `${kind.path}.delete`;
  // The entity holds other money too, so this also makes sure that it is a refund.
  const there = await oneOf(ctx, [settings, kind], { id, operation });
  if (!there.ok) {
    return there;
  }
  const { contactId } = there.value;
  const inner = contactId.slice(contactId.indexOf(':') + 1);
  const free = await untied(ctx, at, [id, inner]);
  return free.ok ? await deleteOne(ctx, targetOf(at), { id }) : free;
}

export const refundWrites = <
  R extends { readonly unallocated: number; readonly contactId: string },
>(
  at: At<R>,
): Required<
  Pick<ObjectHandler<R, RefundWrite, never>, 'create' | 'delete'>
> => ({
  create: async (ctx, input, options) =>
    await createWith(ctx, at, { input, ...options }),
  delete: async (ctx, id) => await deleteWith(ctx, at, id),
});
