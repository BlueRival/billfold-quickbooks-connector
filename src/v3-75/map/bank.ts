// Purchase, Deposit, SalesReceipt and RefundReceipt to the unified bank transactions.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/salesreceipt
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/refundreceipt
// Sandbox companies in the US, Canada and the UK, 2026-12-28:
// - A purchase with `Credit` gives money back to a card, so it is received. A purchase can be from no one,
//   a customer, a vendor or an employee; the last is no contact.
// - A deposit whose lines all bring in payments that waited moves money between two accounts of the
//   company, so it is left out like a transfer. Its cash back is not a line and lowers the total, so
//   it is read as a line that takes something off.
// - A deposit names who paid and the check on each line, so it has a contact or a reference when its
//   lines name one.
// - A refund receipt answers "To Print" for the reference that was sent.
// An id names the entity, because each entity is read by its own path.

import { BankTransaction } from '@billfold/server';
import type {
  Deposit,
  DepositLine,
  DepositDetail,
  Entity,
  Purchase,
  Receipt,
} from '../vendor/bank';
import type { Txn } from '../vendor/document';
import { LEFT_OUT, present, timesOf } from './common';
import type { Mapped } from './common';
import { linedOf } from './document';
import { fromDeposit, fromPurchase } from './refund';
import type { Candidate } from './refund';
import { customer, memoOf, recordOf, voidedNote } from './txn';

/** The entities, by the names that ids give them. */
export const BANK_ENTITIES = [
  'purchase',
  'deposit',
  'salesreceipt',
  'refundreceipt',
] as const;
export type BankEntity = (typeof BANK_ENTITIES)[number];

/** A record that is a bank transaction, unless it turns out to be a refund. */
export interface Found {
  readonly entity: BankEntity;
  /** Its id in QuickBooks. */
  readonly inner: string;
  readonly updatedAt: string;
  readonly record: BankTransaction;
  /** The accounts of its lines. It is a refund when each is a receivable or payable one. */
  readonly heldOn: readonly string[];
  /** The kind of payment of a purchase, which every change of it names. */
  readonly paymentType?: string | undefined;
  /** The department of the whole transaction. */
  readonly department?: string | undefined;
  /** Whether it holds more than its unified lines say, which new lines would remove. */
  readonly holdsMore: boolean;
}

/** What is read of one entity. */
interface Read extends Pick<
  Found,
  'entity' | 'heldOn' | 'paymentType' | 'holdsMore'
> {
  readonly fields: object;
}

/** The record with what every entity has, or nothing when it does not fit the unified model. */
function foundOf(
  txn: Txn,
  { entity, fields, ...rest }: Read,
): Found | undefined {
  const voided = voidedNote(txn);
  const record = BankTransaction.safeParse(
    present({
      ...recordOf(txn),
      ...linedOf(txn),
      id: `${entity}:${txn.Id}`,
      status: voided === undefined ? 'posted' : 'void',
      date: txn.TxnDate,
      memo: memoOf(txn, voided),
      ...fields,
    }),
  );
  return record.success
    ? {
        ...rest,
        entity,
        inner: txn.Id,
        updatedAt: timesOf(txn.MetaData).updatedAt,
        record: record.data,
        department: txn.DepartmentRef?.value,
      }
    : undefined;
}

const heldOnOf = (candidate: Mapped<Candidate>): readonly string[] =>
  candidate === LEFT_OUT || candidate === undefined ? [] : candidate.heldOn;

/** The contact, when it is a customer or a vendor. */
function contactOf(entity: Entity | undefined): string | undefined {
  const role = entity?.type?.toLowerCase();
  return entity !== undefined && (role === 'customer' || role === 'vendor')
    ? `${role}:${entity.value}`
    : undefined;
}

export const purchaseFrom = (txn: Purchase): Mapped<Found> =>
  foundOf(txn, {
    entity: 'purchase',
    fields: {
      direction: txn.Credit === true ? 'received' : 'spent',
      accountId: txn.AccountRef.value,
      contactId: contactOf(txn.EntityRef),
      reference: txn.DocNumber,
    },
    heldOn: heldOnOf(fromPurchase(txn)),
    paymentType: txn.PaymentType,
    holdsMore: false,
  });

/** The lines of a deposit, with the money kept back as one that takes something off. */
function linesOf({ Line: lines, CashBack }: Deposit): readonly DepositLine[] {
  return CashBack === undefined
    ? lines
    : [
        ...lines,
        {
          DetailType: 'DepositLineDetail',
          Amount: -CashBack.Amount,
          Description: CashBack.Memo,
          DepositLineDetail: { AccountRef: CashBack.AccountRef },
        },
      ];
}

/** The one value that is there, or nothing when there are several. */
function onlyOf(values: readonly (string | undefined)[]): string | undefined {
  const there = new Set(values.filter(value => value !== undefined));
  const [only] = there;
  return there.size === 1 ? only : undefined;
}

/** Whether every line says the same, so that new lines can say it again. */
const isAlike = (values: readonly (string | undefined)[]): boolean =>
  new Set(values).size === 1;

/** What the lines of a deposit say about where it came from. */
function originOf(
  details: readonly DepositDetail[],
): Pick<Found, 'holdsMore'> & { readonly fields: object } {
  const contacts = details.map(({ Entity: from }) => contactOf(from));
  const references = details.map(({ CheckNum }) => CheckNum);
  // An employee is no contact, so new lines could not name one again.
  const isLost = details.some(
    ({ Entity: from }, at) => from !== undefined && contacts[at] === undefined,
  );
  return {
    fields: { contactId: onlyOf(contacts), reference: onlyOf(references) },
    holdsMore: isLost || !isAlike(contacts) || !isAlike(references),
  };
}

export function depositFrom(txn: Deposit): Mapped<Found> {
  const details = txn.Line.flatMap(
    ({ DepositLineDetail: detail }) => detail ?? [],
  );
  if (details.length === 0) {
    return LEFT_OUT;
  }
  const { fields, holdsMore } = originOf(details);
  return foundOf(
    { ...txn, Line: linesOf(txn) },
    {
      entity: 'deposit',
      fields: {
        direction: 'received',
        accountId: txn.DepositToAccountRef.value,
        ...fields,
      },
      heldOn: heldOnOf(fromDeposit(txn)),
      holdsMore: holdsMore || txn.CashBack !== undefined,
    },
  );
}

const TO_PRINT = 'To Print';

/** A sale that was paid at once, or one that was paid back at once. */
export const receiptFrom =
  (entity: 'salesreceipt' | 'refundreceipt') =>
  (txn: Receipt): Mapped<Found> =>
    foundOf(txn, {
      entity,
      fields: {
        direction: entity === 'salesreceipt' ? 'received' : 'spent',
        accountId: txn.DepositToAccountRef.value,
        contactId:
          txn.CustomerRef === undefined ? undefined : customer(txn.CustomerRef),
        number: txn.DocNumber,
        reference:
          txn.PaymentRefNum === TO_PRINT ? undefined : txn.PaymentRefNum,
      },
      heldOn: [],
      holdsMore: true,
    });
