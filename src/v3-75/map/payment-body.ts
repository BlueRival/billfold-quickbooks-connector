// A new unified payment or bill payment to its QuickBooks record.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment
// A line is the amount used for one document: Amount and LinkedTxn [{ TxnId, TxnType }]. Only
// invoices and bills are written for now: how a credit or a journal entry is used is not settled.
// Sandbox, 2026-12-19: a bill payment with no lines is fault 2020, so it is refused here. Where the
// money comes from is written by the handler, because a bill payment has to read the account.

import { fromMinorUnits } from '@billfold/server';
import type { BillPaymentCreate, PaymentCreate } from '@billfold/server';
import { createError, err, ok } from '@billfold/server/connector';
import type { Result } from '@billfold/server/connector';
import type { Body } from '../writes';
import { idParts, NOT_OURS } from './common';
import type { Issue } from './common';

export type PaymentWrite = PaymentCreate | BillPaymentCreate;

/** What a payment and a bill payment write differently. */
export interface Deal {
  readonly role: 'customer' | 'vendor';
  readonly contactRef: string;
  /** The field that holds the reference. */
  readonly referenceRef: string;
  /** The one kind of document a line is written for, and its QuickBooks type. */
  readonly documentType: string;
  readonly txnType: string;
  /** What else this kind of payment needs. */
  readonly checks: (input: PaymentWrite) => readonly Issue[];
}

const ONLY_KIND = 'This kind of document cannot be paid here yet.';
const NO_ALLOCATIONS = 'A bill payment pays at least one bill.';

export const PAYMENT: Deal = {
  role: 'customer',
  contactRef: 'CustomerRef',
  referenceRef: 'PaymentRefNum',
  documentType: 'invoice',
  txnType: 'Invoice',
  checks: () => [],
};

export const BILL_PAYMENT: Deal = {
  role: 'vendor',
  contactRef: 'VendorRef',
  referenceRef: 'DocNumber',
  documentType: 'bill',
  txnType: 'Bill',
  checks: ({ allocations }) =>
    allocations.length === 0
      ? [{ path: 'allocations', message: NO_ALLOCATIONS }]
      : [],
};

const textOf = (name: string, value: string | undefined): Body =>
  value === undefined ? {} : { [name]: value };

const numberOf = (minor: number, currency: PaymentWrite['currency']) => {
  const amount = fromMinorUnits(minor, currency);
  return amount.ok ? ok(Number(amount.value)) : amount;
};

interface Money {
  readonly total: number;
  readonly lines: readonly Body[];
}

/** The total and the lines, or the refusal of the first amount the currency cannot show. */
function moneyOf(input: PaymentWrite, deal: Deal): Result<Money> {
  const total = numberOf(input.amount, input.currency);
  if (!total.ok) {
    return total;
  }
  const lines: Body[] = [];
  for (const { documentId, amount } of input.allocations) {
    const used = numberOf(amount, input.currency);
    if (!used.ok) {
      return used;
    }
    lines.push({
      Amount: used.value,
      LinkedTxn: [{ TxnId: documentId, TxnType: deal.txnType }],
    });
  }
  return ok({ total: total.value, lines });
}

function issuesOf(input: PaymentWrite, deal: Deal): readonly Issue[] {
  const contact = idParts(input.contactId, [deal.role]);
  return [
    ...(contact === undefined
      ? [{ path: 'contactId', message: NOT_OURS }]
      : []),
    ...deal.checks(input),
    ...input.allocations.flatMap(({ documentType }, index) =>
      documentType === deal.documentType
        ? []
        : [
            {
              path: `allocations.${String(index)}.documentType`,
              message: ONLY_KIND,
            },
          ],
    ),
  ];
}

/** The record to create, without where the money goes or comes from, or why it cannot be. */
export function paymentBody(input: PaymentWrite, deal: Deal): Result<Body> {
  const money = moneyOf(input, deal);
  if (!money.ok) {
    return money;
  }
  const issues = issuesOf(input, deal);
  const contact = idParts(input.contactId, [deal.role]);
  if (contact === undefined || issues.length > 0) {
    return err(createError('validation_failed', { issues }));
  }
  return ok({
    [deal.contactRef]: { value: contact.id },
    TotalAmt: money.value.total,
    TxnDate: input.date,
    CurrencyRef: { value: input.currency },
    ...(input.exchangeRate === undefined
      ? {}
      : { ExchangeRate: Number(input.exchangeRate) }),
    ...textOf(deal.referenceRef, input.reference),
    ...textOf('PrivateNote', input.memo),
    Line: money.value.lines,
  });
}
