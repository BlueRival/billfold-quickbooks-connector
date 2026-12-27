// A new unified payment or bill payment to its QuickBooks record.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment
// A line is the amount used for one document: Amount and LinkedTxn [{ TxnId, TxnType }]. The amount
// is positive for a credit and for a journal entry too, whichever way it goes.
// Sandbox, 2026-12-19: a bill payment with no lines is fault 2020, so it is refused here. Sandbox,
// 2026-12-26: a bill payment that uses a credit is saved with the bills less the credits as its
// total, whatever total is sent, with no error, so any other amount is refused here. Where the money
// comes from is written by the handler, because a bill payment has to read the account.

import { fromMinorUnits } from '@billfold/server';
import type {
  BillPaymentCreate,
  PaymentAllocation,
  PaymentCreate,
} from '@billfold/server';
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
  /** What else this kind of payment needs. */
  readonly checks: (input: PaymentWrite) => readonly Issue[];
}

const NO_ALLOCATIONS = 'A bill payment is used for at least one document.';
const NOT_THE_REST =
  'A bill payment that uses a credit comes to the bills less the credits.';

/** The QuickBooks type of each kind of document. */
const TXN_TYPES: Readonly<Record<PaymentAllocation['documentType'], string>> = {
  invoice: 'Invoice',
  credit_note: 'CreditMemo',
  bill: 'Bill',
  vendor_credit: 'VendorCredit',
  journal_entry: 'JournalEntry',
};

/** What each allocation takes off the payment. A credit adds to it. */
const costsOf = ({ allocations }: PaymentWrite): readonly number[] =>
  allocations.map(({ documentType, amount }) =>
    documentType === 'vendor_credit' ? -amount : amount,
  );

/** What a bill payment with these allocations cannot be, or loses with no error. */
function billIssues(input: PaymentWrite): readonly Issue[] {
  const costs = costsOf(input);
  if (costs.length === 0) {
    return [{ path: 'allocations', message: NO_ALLOCATIONS }];
  }
  const isRest = costs.reduce((sum, cost) => sum + cost, 0) === input.amount;
  return isRest || costs.every(cost => cost >= 0)
    ? []
    : [{ path: 'amount', message: NOT_THE_REST }];
}

export const PAYMENT: Deal = {
  role: 'customer',
  contactRef: 'CustomerRef',
  referenceRef: 'PaymentRefNum',
  checks: () => [],
};

export const BILL_PAYMENT: Deal = {
  role: 'vendor',
  contactRef: 'VendorRef',
  referenceRef: 'DocNumber',
  checks: billIssues,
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
function moneyOf(input: PaymentWrite): Result<Money> {
  const total = numberOf(input.amount, input.currency);
  if (!total.ok) {
    return total;
  }
  const lines: Body[] = [];
  for (const { documentType, documentId, amount } of input.allocations) {
    const used = numberOf(Math.abs(amount), input.currency);
    if (!used.ok) {
      return used;
    }
    lines.push({
      Amount: used.value,
      LinkedTxn: [{ TxnId: documentId, TxnType: TXN_TYPES[documentType] }],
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
  ];
}

/** The record to create, without where the money goes or comes from, or why it cannot be. */
export function paymentBody(input: PaymentWrite, deal: Deal): Result<Body> {
  const money = moneyOf(input);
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
