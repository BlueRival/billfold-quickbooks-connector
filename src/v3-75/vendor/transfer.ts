// The parts of Transfer and CreditCardPayment that the connector reads.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/transfer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditcardpayment
// and checked against sandbox companies in the US, Canada and the UK on 2026-12-28: the second comes as
// CreditCardPaymentTxn, and ExchangeRate is there only in a company with several currencies.

import { z } from 'zod';
import { MetaData } from './metadata';

const Ref = z.object({ value: z.string().min(1) });

const MOVED = {
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  Amount: z.number(),
  TxnDate: z.string(),
  CurrencyRef: Ref,
  ExchangeRate: z.number().optional(),
  PrivateNote: z.string().optional(),
  MetaData,
} as const;

export const Transfer = z
  .object({ ...MOVED, FromAccountRef: Ref, ToAccountRef: Ref })
  .readonly();
export type Transfer = z.infer<typeof Transfer>;

export const CardPayment = z
  .object({
    ...MOVED,
    BankAccountRef: Ref,
    CreditCardAccountRef: Ref,
    CheckNum: z.string().optional(),
  })
  .readonly();
export type CardPayment = z.infer<typeof CardPayment>;

export const TransferQueryResponse = z.object({
  QueryResponse: z.object({ Transfer: z.array(Transfer).default([]) }),
});
export const TransferResponse = z.object({ Transfer });

export const CardPaymentQueryResponse = z.object({
  QueryResponse: z.object({
    CreditCardPaymentTxn: z.array(CardPayment).default([]),
  }),
});
export const CardPaymentResponse = z.object({
  CreditCardPaymentTxn: CardPayment,
});
