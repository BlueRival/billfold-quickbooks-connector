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
// - A line for a check, an expense or a deposit is money that was paid back, a record of its own (see
//   ./repaid.ts). A payment that only ties a refund to a credit is no payment, so it is left out.
// A line for any other transaction has no unified kind of document, so a payment with one is not read.

import {
  BillPayment as UnifiedBillPayment,
  Payment as UnifiedPayment,
} from '@billfold/server';
import type { Owed } from '../owed';
import type { BillPayment, Payment, Txn } from '../vendor/payment';
import type { z } from 'zod';
import { LEFT_OUT, decimal, present } from './common';
import type { Mapped } from './common';
import { REFUND, splitOf } from './repaid';
import type { PaidLine, Repaid } from './repaid';
import { customer, memoOf, moneyIn, recordOf, vendor, voidedNote } from './txn';
import type { Named } from './txn';

/** What a line for one type of transaction is, and whether it is a credit. */
interface Use {
  readonly documentType: string;
  readonly credit: boolean;
}
const JOURNAL: Use = { documentType: 'journal_entry', credit: false };
const PAID_BACK: Use = { documentType: REFUND, credit: false };
type Uses = Readonly<Partial<Record<string, Use>>>;

const FROM_CUSTOMER: Uses = {
  Invoice: { documentType: 'invoice', credit: false },
  CreditMemo: { documentType: 'credit_note', credit: true },
  JournalEntry: JOURNAL,
  Check: PAID_BACK,
  Expense: PAID_BACK,
};
const TO_VENDOR: Uses = {
  Bill: { documentType: 'bill', credit: false },
  VendorCredit: { documentType: 'vendor_credit', credit: true },
  JournalEntry: JOURNAL,
  Deposit: PAID_BACK,
};

/** The sign of a line: a journal entry's comes from the entry, every other line is positive. */
const signOf = (
  use: Use,
  journalId: string,
  parties: Pick<Parties, 'owed' | 'contact'>,
) =>
  use === JOURNAL
    ? parties.owed({ journalId, contactId: parties.contact.value })
    : 1;

/** What each line was used for, or nothing when one is for a transaction of another type or unclear. */
function linesOf(
  txn: Txn,
  parties: Pick<Parties, 'uses' | 'owed' | 'contact'>,
): readonly PaidLine[] | undefined {
  const money = moneyIn(txn.CurrencyRef.value);
  const read = txn.Line.flatMap(({ Amount, LinkedTxn }) =>
    LinkedTxn.map(({ TxnId, TxnType }) => {
      const use = parties.uses[TxnType];
      const sign = use === undefined ? undefined : signOf(use, TxnId, parties);
      const amount = sign === undefined ? undefined : money(Amount * sign);
      return use === undefined || amount === undefined
        ? undefined
        : { ...use, documentId: TxnId, amount };
    }),
  );
  const found = read.flatMap(one => (one === undefined ? [] : [one]));
  return found.length === read.length ? found : undefined;
}

/** What is left of the amount: credits add to what the documents and the refunds leave. */
const unallocatedOf = (amount: number, lines: readonly PaidLine[]): number =>
  lines.reduce(
    (left, { amount: used, credit }) => left + (credit ? used : -used),
    amount,
  );

interface Parties {
  readonly contact: Named;
  readonly contactId: string;
  readonly accountId: Named | undefined;
  readonly reference: string | undefined;
  readonly uses: Uses;
  /** What the payment itself is, for a refund of it. */
  readonly documentType: string;
  readonly owed: Owed;
}

/** What the payment was used for and what it paid back, or nothing when that is unclear. */
function usedBy(txn: Txn, parties: Parties) {
  const lines = linesOf(txn, parties);
  const amount = moneyIn(txn.CurrencyRef.value)(txn.TotalAmt);
  if (lines === undefined || amount === undefined) {
    return undefined;
  }
  const { documentType } = parties;
  const payment = { documentType, documentId: txn.Id, left: amount };
  const split = splitOf(lines, payment);
  return { ...split, amount, unallocated: unallocatedOf(amount, lines) };
}

/** The fields every payment has, left out when it only ties refunds to credits. */
function paymentOf(txn: Txn, parties: Parties): Mapped<object> {
  const used = usedBy(txn, parties);
  if (used === undefined) {
    return undefined;
  }
  const { lines, repaid, amount, unallocated } = used;
  if (amount === 0 && lines.length === 0 && repaid.length > 0) {
    return LEFT_OUT;
  }
  const voided = txn.Line.length === 0 ? voidedNote(txn) : undefined;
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
    allocations: lines.map(({ credit: _credit, ...rest }) => rest),
    unallocated,
  });
}

const checked = <R>(fields: Mapped<object>, schema: z.ZodType<R>): Mapped<R> =>
  fields === LEFT_OUT ? LEFT_OUT : schema.safeParse(fields).data;

/** What a payment paid back. Lines that say nothing about that are not looked at. */
const repaidOf =
  (uses: Uses, documentType: string) =>
  (txn: Txn): readonly Repaid[] => {
    const money = moneyIn(txn.CurrencyRef.value);
    const lines = txn.Line.flatMap(({ Amount, LinkedTxn }) =>
      LinkedTxn.flatMap(({ TxnId, TxnType }) => {
        const use = uses[TxnType];
        const amount = money(Amount);
        return use === undefined || amount === undefined
          ? []
          : [{ ...use, documentId: TxnId, amount }];
      }),
    );
    const left = money(txn.TotalAmt) ?? 0;
    return splitOf(lines, { documentType, documentId: txn.Id, left }).repaid;
  };

/** What a payment of a customer paid back to them. */
export const repaidByPayment = repaidOf(FROM_CUSTOMER, 'payment');
/** What a bill payment got back from the vendor. */
export const repaidByBillPayment = repaidOf(TO_VENDOR, 'bill_payment');

/** The unified payment, or nothing when the record does not fit the unified model. */
export const paymentFrom = (txn: Payment, owed: Owed): Mapped<UnifiedPayment> =>
  checked(
    paymentOf(txn, {
      documentType: 'payment',
      contact: txn.CustomerRef,
      contactId: customer(txn.CustomerRef),
      accountId: txn.DepositToAccountRef,
      reference: txn.PaymentRefNum,
      uses: FROM_CUSTOMER,
      owed,
    }),
    UnifiedPayment,
  );

/** The unified bill payment. The money comes from the bank account or the credit card account. */
export const billPaymentFrom = (
  txn: BillPayment,
  owed: Owed,
): Mapped<UnifiedBillPayment> =>
  checked(
    paymentOf(txn, {
      documentType: 'bill_payment',
      contact: txn.VendorRef,
      contactId: vendor(txn.VendorRef),
      accountId:
        txn.CheckPayment?.BankAccountRef ?? txn.CreditCardPayment?.CCAccountRef,
      reference: txn.DocNumber,
      uses: TO_VENDOR,
      owed,
    }),
    UnifiedBillPayment,
  );
