// A unified bank transaction, new or changed, to its QuickBooks record.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// Sandbox companies in the US and the UK, 2026-12-28:
// - Money that is spent, or given back to a credit card, is a purchase. Any other money that is received
//   is a deposit, which cannot go to a credit card (fault 6430).
// - A change of a purchase always names its PaymentType, and one of a deposit its DepositToAccountRef
//   (fault 2020).
// - The lines of a sparse update of a purchase replace all lines. Those of a deposit are added to the lines that
//   are there, so new lines are sent as a full update, which clears what it does not name.
// - A line of a deposit says with TaxApplicableOn that its tax is one on sales. Without it the tax is one on
//   purchases.

import type {
  BankTransaction,
  BankTransactionCreate,
  BankTransactionUpdate,
  DocumentLine,
  DocumentLineWrite,
} from '@billfold/server';
import type { Result } from '@billfold/server/connector';
import type { MoneyAccount } from '../money-account';
import type { Body } from '../writes';
import type { BankEntity, Found } from './bank';
import { idParts, NOT_OURS } from './common';
import type { Issue } from './common';
import { linedBody, PURCHASE } from './document-body';
import type { Built } from './document-body';
import type { DocumentTax } from './document-tax';

export const ROLES = ['customer', 'vendor'] as const;
const CARD = 'Credit Card';

const textOf = (name: string, value: string | undefined): Body =>
  value === undefined ? {} : { [name]: value };

/** The fields that both entities have. */
const headOf = (input: BankTransactionUpdate): Body => ({
  ...textOf('TxnDate', input.date),
  ...(input.exchangeRate === undefined
    ? {}
    : { ExchangeRate: Number(input.exchangeRate) }),
  ...textOf('PrivateNote', input.memo),
});

/** How QuickBooks names the contact, and what is wrong with one it cannot name. */
function entityTo(contactId: string | undefined): {
  readonly entity: Body | undefined;
  readonly issues: readonly Issue[];
} {
  if (contactId === undefined) {
    return { entity: undefined, issues: [] };
  }
  const parts = idParts(contactId, ROLES);
  return parts === undefined
    ? { entity: undefined, issues: [{ path: 'contactId', message: NOT_OURS }] }
    : {
        entity: {
          value: parts.id,
          type: parts.prefix === 'customer' ? 'Customer' : 'Vendor',
        },
        issues: [],
      };
}

const ACCOUNT_ONLY =
  'A line of money that was received names an account and no item.';

/** The detail of each line of a deposit, which says who paid and with which check. */
const depositDetail =
  (own: Body) =>
  ({ itemId, accountId }: DocumentLineWrite, priced: Body): Body | string =>
    accountId === undefined || itemId !== undefined
      ? ACCOUNT_ONLY
      : {
          DetailType: 'DepositLineDetail',
          DepositLineDetail: {
            AccountRef: { value: accountId },
            ...priced,
            ...('TaxCodeRef' in priced ? { TaxApplicableOn: 'Sales' } : {}),
            ...own,
          },
        };

/** The entity that holds money of this direction in an account of this type. */
export const entityFor = (
  direction: BankTransactionCreate['direction'],
  { type }: MoneyAccount,
): BankEntity =>
  direction === 'spent' || type === CARD ? 'purchase' : 'deposit';

function purchaseHead(
  input: BankTransactionCreate,
  { id, type }: MoneyAccount,
): Built {
  const { entity, issues } = entityTo(input.contactId);
  const body = {
    PaymentType: type === CARD ? 'CreditCard' : 'Cash',
    AccountRef: { value: id },
    ...(input.direction === 'received' ? { Credit: true } : {}),
    ...(entity === undefined ? {} : { EntityRef: entity }),
    ...textOf('DocNumber', input.reference),
    ...headOf(input),
  };
  return { body, issues };
}

/** What a deposit is written with: its fields, and its new lines with their tax. */
type DepositWrite = Pick<
  BankTransactionCreate,
  'accountId' | 'contactId' | 'currency' | 'reference'
> &
  BankTransactionUpdate;

function depositBody(input: DepositWrite, tax: DocumentTax): Result<Body> {
  const { entity, issues } = entityTo(input.contactId);
  const own = {
    ...(entity === undefined ? {} : { Entity: entity }),
    ...textOf('CheckNum', input.reference),
  };
  const head = {
    body: { DepositToAccountRef: { value: input.accountId }, ...headOf(input) },
    issues,
  };
  const deal = { detail: depositDetail(own) };
  return linedBody(input.currency, deal, { tax, head });
}

/** The record to create, or every reason it cannot be written. */
export const bankBody = (
  input: BankTransactionCreate,
  account: MoneyAccount,
  tax: DocumentTax,
): Result<Body> =>
  entityFor(input.direction, account) === 'deposit'
    ? depositBody(input, tax)
    : linedBody(input.currency, PURCHASE, {
        tax,
        head: purchaseHead(input, account),
      });

const VOID = 'A transaction that was voided cannot be changed.';
const MODE_ALONE = 'A change of the tax mode needs the lines with it.';
const KEPT =
  'This transaction has a line that new lines would remove, or that cannot be written.';
const RECEIPT =
  'The lines of a sales receipt or a refund receipt cannot be changed.';
const REFERENCE_ALONE =
  'A change of the reference of money that was received needs the lines with it.';
const NO_REFERENCE = 'A reference can be replaced, not removed.';
const NOT_KEPT = 'This transaction does not keep a new reference.';

/** Whether a line has a part that is not written. */
const isMore = ({ itemId, accountId, tracking }: DocumentLine): boolean =>
  tracking.some(({ categoryId }) => categoryId === 'class') ||
  (itemId === undefined && accountId === undefined);

const isReceipt = (entity: BankEntity): boolean =>
  entity === 'salesreceipt' || entity === 'refundreceipt';

function referenceIssue(
  { reference, lines }: BankTransactionUpdate,
  entity: BankEntity,
): string | undefined {
  if (reference === undefined) {
    return undefined;
  }
  if (reference === '') {
    return NO_REFERENCE;
  }
  if (entity === 'refundreceipt') {
    return NOT_KEPT;
  }
  return entity === 'deposit' && lines === undefined
    ? REFERENCE_ALONE
    : undefined;
}

function linesIssue(
  { lines, taxMode }: BankTransactionUpdate,
  { entity, record, holdsMore }: Found,
): string | undefined {
  if (lines === undefined) {
    return (taxMode ?? record.taxMode) === record.taxMode
      ? undefined
      : MODE_ALONE;
  }
  if (isReceipt(entity)) {
    return RECEIPT;
  }
  return holdsMore || record.lines.some(isMore) ? KEPT : undefined;
}

/** What QuickBooks would lose of a change, or cannot do. */
export function bankIssues(
  changes: BankTransactionUpdate,
  current: Found,
): readonly Issue[] {
  if (current.record.status === 'void') {
    return [{ path: 'status', message: VOID }];
  }
  const reference = referenceIssue(changes, current.entity);
  const lines = linesIssue(changes, current);
  return [
    ...(reference === undefined
      ? []
      : [{ path: 'reference', message: reference }]),
    ...(lines === undefined ? [] : [{ path: 'lines', message: lines }]),
  ];
}

/** The change of everything but the lines. */
export function changedHead(
  changes: BankTransactionUpdate,
  { entity, record, paymentType }: Found,
): Body {
  const head = headOf(changes);
  if (entity === 'deposit') {
    return { DepositToAccountRef: { value: record.accountId }, ...head };
  }
  return isReceipt(entity)
    ? { ...textOf('PaymentRefNum', changes.reference), ...head }
    : {
        ...textOf('PaymentType', paymentType),
        ...textOf('DocNumber', changes.reference),
        ...head,
      };
}

/** The change with new lines, or every reason they cannot be written. */
export function changedLines(
  changes: BankTransactionUpdate,
  current: Found,
  tax: DocumentTax,
): Result<Body> {
  const { entity, record, department } = current;
  if (entity !== 'deposit') {
    const head = { body: changedHead(changes, current), issues: [] };
    return linedBody(record.currency, PURCHASE, { tax, head });
  }
  const { accountId, currency, contactId } = record;
  const made = depositBody(
    {
      ...present(record),
      ...changes,
      accountId,
      currency,
      ...(contactId === undefined ? {} : { contactId }),
    },
    tax,
  );
  const whole: Body = {
    sparse: false,
    ...(department === undefined
      ? {}
      : { DepartmentRef: { value: department } }),
  };
  return made.ok ? { ...made, value: { ...made.value, ...whole } } : made;
}

/** The fields of the record that a full update has to name again. */
const present = ({
  date,
  exchangeRate,
  memo,
  reference,
}: BankTransaction): BankTransactionUpdate => ({
  date,
  ...(exchangeRate === undefined ? {} : { exchangeRate }),
  ...(memo === undefined ? {} : { memo }),
  ...(reference === undefined ? {} : { reference }),
});
