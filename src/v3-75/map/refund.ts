// Purchase and Deposit to the unified refunds.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// - https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions
// Only a purchase whose lines are all on a receivable account, for a customer, is a refund, and only
// a deposit whose lines are all on a payable account, from one vendor. Both types hold everything
// else that goes out or comes in, so the others are left out.

import { Refund, VendorRefund } from '@billfold/server';
import type { Deposit, Purchase, Txn } from '../vendor/refund';
import { LEFT_OUT, decimal, present, timesOf } from './common';
import type { Mapped } from './common';
import type { Repaid } from './repaid';
import { customer, memoOf, moneyIn, recordOf, vendor, voidedNote } from './txn';

/** A record that can be a refund: it names a contact, and an account on each line. */
export interface Candidate {
  readonly updatedAt: string;
  readonly txn: Txn;
  /** The QuickBooks id of the contact. */
  readonly contactId: string;
  /** The accounts of its lines. It is a refund when each is a receivable or payable one. */
  readonly heldOn: readonly string[];
  readonly accountId: string | undefined;
  readonly reference: string | undefined;
}

interface Named {
  readonly value: string;
}

/** The record as a candidate, or left out when a line has no account or no one is named. */
function candidate(
  txn: Txn,
  contactId: string | undefined,
  {
    accounts,
    ...rest
  }: Pick<Candidate, 'accountId' | 'reference'> & {
    readonly accounts: readonly (Named | undefined)[];
  },
): Mapped<Candidate> {
  const heldOn = accounts.flatMap(ref => (ref === undefined ? [] : ref.value));
  return contactId === undefined ||
    heldOn.length === 0 ||
    heldOn.length < accounts.length
    ? LEFT_OUT
    : {
        ...rest,
        updatedAt: timesOf(txn.MetaData).updatedAt,
        txn,
        contactId,
        heldOn,
      };
}

/** A purchase, if it can be a refund. A purchase with `Credit` gives money to a card. */
export const fromPurchase = (txn: Purchase): Mapped<Candidate> =>
  candidate(
    txn,
    txn.EntityRef?.type === 'Customer' && txn.Credit !== true
      ? txn.EntityRef.value
      : undefined,
    {
      accountId: txn.AccountRef?.value,
      reference: txn.DocNumber,
      accounts: txn.Line.map(
        ({ AccountBasedExpenseLineDetail: detail }) => detail?.AccountRef,
      ),
    },
  );

/** A deposit, if it can be a refund. The type of the entity comes back as VENDOR. */
export function fromDeposit(txn: Deposit): Mapped<Candidate> {
  const details = txn.Line.map(({ DepositLineDetail }) => DepositLineDetail);
  const vendors = new Set(
    details.map(detail =>
      detail?.Entity?.type?.toUpperCase() === 'VENDOR'
        ? detail.Entity.value
        : undefined,
    ),
  );
  const [only] = vendors;
  return candidate(txn, vendors.size === 1 ? only : undefined, {
    accountId: txn.DepositToAccountRef?.value,
    reference: details[0]?.CheckNum,
    accounts: details.map(detail => detail?.AccountRef),
  });
}

/** The fields of a refund, with what the payments say that it pays back. */
function fieldsOf(
  { txn, accountId, reference }: Candidate,
  repaid: readonly Repaid[],
): object {
  const voided = voidedNote(txn);
  const amount = moneyIn(txn.CurrencyRef.value)(txn.TotalAmt);
  const mine = repaid.filter(({ refundId }) => refundId === txn.Id);
  const used = mine.reduce((sum, part) => sum + part.amount, 0);
  return present({
    ...recordOf(txn),
    status: voided === undefined ? 'posted' : 'void',
    date: txn.TxnDate,
    currency: txn.CurrencyRef.value,
    exchangeRate: decimal(txn.ExchangeRate),
    amount,
    accountId,
    reference,
    memo: memoOf(txn, voided),
    allocations: mine.map(({ refundId: _refund, ...part }) => part),
    unallocated: amount === undefined ? undefined : amount - used,
  });
}

export const refundFrom = (
  found: Candidate,
  repaid: readonly Repaid[],
): Refund | undefined =>
  Refund.safeParse({
    ...fieldsOf(found, repaid),
    contactId: customer({ value: found.contactId }),
  }).data;

export const vendorRefundFrom = (
  found: Candidate,
  repaid: readonly Repaid[],
): VendorRefund | undefined =>
  VendorRefund.safeParse({
    ...fieldsOf(found, repaid),
    contactId: vendor({ value: found.contactId }),
  }).data;
