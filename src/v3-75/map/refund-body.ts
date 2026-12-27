// A new unified refund to its QuickBooks records: the money, and the payment that ties it to what it
// pays back.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// - https://developer.intuit.com/app/developer/qbo/docs/workflows/manage-linked-transactions
// US sandbox, 2026-12-27: a purchase of PaymentType Cash or CreditCard is tied with the type Expense,
// and one of PaymentType Check with Check; the other type is fault 610. So a refund is always an
// expense here. A bill payment of 0 still needs its bank account (fault 2020).

import type { Body } from '../writes';
import type { RefundWrite } from '../refund-credit';

/** The refund as QuickBooks amounts and ids. */
export interface Money {
  readonly input: RefundWrite;
  readonly amount: number;
  /** The QuickBooks id of the contact. */
  readonly contactId: string;
  /** The receivable or payable account. */
  readonly heldOn: string;
  /** The account that the money leaves or goes into, and its type. */
  readonly account: { readonly id: string; readonly type: string };
}

const refOf = (value: string): Body => ({ value });

/** What the money and the payment both say. */
const headOf = ({ input }: Pick<Money, 'input'>): Body => ({
  TxnDate: input.date,
  CurrencyRef: refOf(input.currency),
  ...(input.exchangeRate === undefined
    ? {}
    : { ExchangeRate: Number(input.exchangeRate) }),
});

const noteOf = ({ input }: Money): Body =>
  input.memo === undefined ? {} : { PrivateNote: input.memo };

export const purchaseBody = (money: Money): Body => ({
  ...headOf(money),
  PaymentType: money.account.type === 'Credit Card' ? 'CreditCard' : 'Cash',
  AccountRef: refOf(money.account.id),
  EntityRef: { value: money.contactId, type: 'Customer' },
  ...(money.input.reference === undefined
    ? {}
    : { DocNumber: money.input.reference }),
  ...noteOf(money),
  Line: [
    {
      Amount: money.amount,
      DetailType: 'AccountBasedExpenseLineDetail',
      AccountBasedExpenseLineDetail: { AccountRef: refOf(money.heldOn) },
    },
  ],
});

export const depositBody = (money: Money): Body => ({
  ...headOf(money),
  DepositToAccountRef: refOf(money.account.id),
  ...noteOf(money),
  Line: [
    {
      Amount: money.amount,
      DetailType: 'DepositLineDetail',
      DepositLineDetail: {
        AccountRef: refOf(money.heldOn),
        Entity: { value: money.contactId, type: 'Vendor' },
        ...(money.input.reference === undefined
          ? {}
          : { CheckNum: money.input.reference }),
      },
    },
  ],
});

export const lineOf = (
  amount: number,
  [type, id]: readonly [string, string],
): Body => ({ Amount: amount, LinkedTxn: [{ TxnId: id, TxnType: type }] });

/** The payment of 0 that ties a refund to a credit memo. */
export const paymentTie = (money: Money, lines: readonly Body[]): Body => ({
  ...headOf(money),
  CustomerRef: refOf(money.contactId),
  TotalAmt: 0,
  Line: lines,
});

/** The bill payment of 0 that ties a refund to a vendor credit. */
export const billPaymentTie = (money: Money, lines: readonly Body[]): Body => ({
  ...headOf(money),
  VendorRef: refOf(money.contactId),
  PayType: 'Check',
  CheckPayment: { BankAccountRef: refOf(money.account.id) },
  TotalAmt: 0,
  Line: lines,
});
