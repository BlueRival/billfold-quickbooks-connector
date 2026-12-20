// The parts of Payment and BillPayment that the connector reads.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/billpayment
// and checked against the sandbox on 2026-12-20: a line has no DetailType, only an Amount and the
// one transaction it was used for in LinkedTxn.

import { z } from 'zod';

const Ref = z.object({ value: z.string().min(1) });

/** A line: the amount used for one transaction. */
const Line = z.object({
  Amount: z.number(),
  LinkedTxn: z
    .array(z.object({ TxnId: z.string().min(1), TxnType: z.string() }))
    .length(1)
    .readonly(),
});
export type Line = z.infer<typeof Line>;

const Txn = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  TxnDate: z.string(),
  CurrencyRef: Ref,
  ExchangeRate: z.number().optional(),
  PrivateNote: z.string().optional(),
  TotalAmt: z.number(),
  Line: z.array(Line).readonly().default([]),
  MetaData: z.object({
    CreateTime: z.iso.datetime({ offset: true }),
    LastUpdatedTime: z.iso.datetime({ offset: true }),
  }),
});
export type Txn = z.infer<typeof Txn>;

export const Payment = Txn.extend({
  CustomerRef: Ref,
  // Left out when the money went to Undeposited Funds.
  DepositToAccountRef: Ref.optional(),
  PaymentRefNum: z.string().optional(),
});
export type Payment = z.infer<typeof Payment>;

export const BillPayment = Txn.extend({
  VendorRef: Ref,
  DocNumber: z.string().optional(),
  CheckPayment: z.object({ BankAccountRef: Ref.optional() }).optional(),
  CreditCardPayment: z.object({ CCAccountRef: Ref.optional() }).optional(),
});
export type BillPayment = z.infer<typeof BillPayment>;

export const PaymentQueryResponse = z.object({
  QueryResponse: z.object({ Payment: z.array(Payment).default([]) }),
});
export const BillPaymentQueryResponse = z.object({
  QueryResponse: z.object({ BillPayment: z.array(BillPayment).default([]) }),
});

export const PaymentResponse = z.object({ Payment });
export const BillPaymentResponse = z.object({ BillPayment });
