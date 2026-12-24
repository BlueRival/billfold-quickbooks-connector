// Payment and BillPayment to the unified payments.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment
// What the pages leave open was settled in the sandbox on 2026-12-20:
// - A line for a credit memo or vendor credit has a positive amount that is taken off what the
//   other lines use: an invoice of 100 paid with a credit memo of 100 is a payment of 0. So what is
//   left of a payment is its total less the lines for documents plus the lines for credits. This
//   matches UnappliedAmt on payments; bill payments have no such field.
// - A void sets the total to 0, empties the lines and writes "Voided" before the note.
// - A line for a journal entry has a positive amount whichever way the entry moved what the
//   contact owes; the sign comes from the entry itself (see ../owed.ts).
// A line for any other transaction (a check, an expense) has no unified kind of document, so a
// payment with one is not read.

import {
  BillPayment as UnifiedBillPayment,
  Payment as UnifiedPayment,
} from '@billfold/server';
import type { PaymentAllocation } from '@billfold/server';
import type { Owed } from '../owed';
import type { BillPayment, Line, Payment, Txn } from '../vendor/payment';
import { decimal, present } from './common';
import { customer, memoOf, moneyIn, recordOf, vendor, voidedNote } from './txn';
import type { Money, Named } from './txn';

/** What a line for one type of transaction is, and whether it is a credit. */
interface Use {
  readonly documentType: PaymentAllocation['documentType'];
  readonly credit: boolean;
}
const JOURNAL: Use = { documentType: 'journal_entry', credit: false };
type Uses = Readonly<Partial<Record<string, Use>>>;

const FROM_CUSTOMER: Uses = {
  Invoice: { documentType: 'invoice', credit: false },
  CreditMemo: { documentType: 'credit_note', credit: true },
  JournalEntry: JOURNAL,
};
const TO_VENDOR: Uses = {
  Bill: { documentType: 'bill', credit: false },
  VendorCredit: { documentType: 'vendor_credit', credit: true },
  JournalEntry: JOURNAL,
};

interface Allocation {
  readonly documentType: string;
  readonly documentId: string;
  readonly amount: number | undefined;
  readonly credit: boolean;
}

/** The sign of a line: a journal entry's comes from the entry, every other line is positive. */
const signOf = (use: Use, journalId: string, parties: Parties) =>
  use === JOURNAL
    ? parties.owed({ journalId, contactId: parties.contact.value })
    : 1;

/** The allocations, or nothing when a line is for a transaction of another type or unclear. */
function allocationsOf(
  lines: readonly Line[],
  parties: Parties,
  money: Money,
): readonly Allocation[] | undefined {
  const read = lines.flatMap(({ Amount, LinkedTxn }) =>
    LinkedTxn.map(({ TxnId, TxnType }) => {
      const use = parties.uses[TxnType];
      const sign = use === undefined ? undefined : signOf(use, TxnId, parties);
      return use === undefined || sign === undefined
        ? undefined
        : { ...use, documentId: TxnId, amount: money(Amount * sign) };
    }),
  );
  const found = read.flatMap(one => (one === undefined ? [] : [one]));
  return found.length === read.length ? found : undefined;
}

/** What is left of the amount: credits add to what the documents leave. */
function unallocatedOf(
  amount: number | undefined,
  allocations: readonly Allocation[],
): number | undefined {
  return allocations.reduce<number | undefined>(
    (left, { amount: used, credit }) =>
      left === undefined || used === undefined
        ? undefined
        : left + (credit ? used : -used),
    amount,
  );
}

interface Parties {
  readonly contact: Named;
  readonly contactId: string;
  readonly accountId: Named | undefined;
  readonly reference: string | undefined;
  readonly uses: Uses;
  readonly owed: Owed;
}

/** The fields every payment has, with nothing for a field that has no value. */
function paymentOf(txn: Txn, parties: Parties): object {
  const money = moneyIn(txn.CurrencyRef.value);
  const voided = txn.Line.length === 0 ? voidedNote(txn) : undefined;
  const amount = money(txn.TotalAmt);
  const allocations = allocationsOf(txn.Line, parties, money);
  return present({
    ...recordOf(txn),
    status: voided === undefined ? 'posted' : 'void',
    contactId: parties.contactId,
    date: txn.TxnDate,
    currency: txn.CurrencyRef.value,
    exchangeRate: decimal(txn.ExchangeRate),
    amount,
    accountId: parties.accountId?.value,
    reference: parties.reference,
    memo: memoOf(txn, voided),
    allocations: allocations?.map(({ credit: _credit, ...rest }) => rest),
    unallocated:
      allocations === undefined
        ? undefined
        : unallocatedOf(amount, allocations),
  });
}

/** The unified payment, or nothing when the record does not fit the unified model. */
export const paymentFrom = (
  txn: Payment,
  owed: Owed,
): UnifiedPayment | undefined =>
  UnifiedPayment.safeParse(
    paymentOf(txn, {
      contact: txn.CustomerRef,
      contactId: customer(txn.CustomerRef),
      accountId: txn.DepositToAccountRef,
      reference: txn.PaymentRefNum,
      uses: FROM_CUSTOMER,
      owed,
    }),
  ).data;

/** The unified bill payment. The money comes from the bank account or the credit card account. */
export const billPaymentFrom = (
  txn: BillPayment,
  owed: Owed,
): UnifiedBillPayment | undefined =>
  UnifiedBillPayment.safeParse(
    paymentOf(txn, {
      contact: txn.VendorRef,
      contactId: vendor(txn.VendorRef),
      accountId:
        txn.CheckPayment?.BankAccountRef ?? txn.CreditCardPayment?.CCAccountRef,
      reference: txn.DocNumber,
      uses: TO_VENDOR,
      owed,
    }),
  ).data;
