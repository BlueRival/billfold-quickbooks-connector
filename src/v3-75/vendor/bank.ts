// The parts of Purchase, Deposit, SalesReceipt and RefundReceipt that the connector reads.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/salesreceipt
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/refundreceipt
// and checked against sandbox companies in the US, Canada and the UK on 2026-12-28: a line of a
// deposit that brings in a payment that waited has LinkedTxn, and no DetailType and no detail. The type of an entity
// is written Vendor on a purchase and VENDOR on a deposit.

import { z } from 'zod';
import { AnyLine, Txn } from './document';

const Ref = z.object({ value: z.string().min(1) });
const Entity = Ref.extend({ type: z.string().optional() });
export type Entity = z.infer<typeof Entity>;

export const Purchase = Txn.extend({
  PaymentType: z.string(),
  AccountRef: Ref,
  // True when a credit card is given money back.
  Credit: z.boolean().optional(),
  EntityRef: Entity.optional(),
});
export type Purchase = z.infer<typeof Purchase>;

const DepositDetail = z.object({
  AccountRef: Ref.optional(),
  ClassRef: Ref.optional(),
  TaxCodeRef: Ref.optional(),
  Entity: Entity.optional(),
  CheckNum: z.string().optional(),
});
export type DepositDetail = z.infer<typeof DepositDetail>;

const DepositLine = AnyLine.extend({
  DetailType: z.string().default('DepositLineDetail'),
  DepositLineDetail: DepositDetail.optional(),
});
export type DepositLine = z.infer<typeof DepositLine>;

export const Deposit = Txn.extend({
  DepositToAccountRef: Ref,
  Line: z.array(DepositLine).readonly().default([]),
  // Money of the deposit that was kept back, for example as petty cash.
  CashBack: z
    .object({
      AccountRef: Ref.optional(),
      Amount: z.number(),
      Memo: z.string().optional(),
    })
    .optional(),
});
export type Deposit = z.infer<typeof Deposit>;

const Receipt = Txn.extend({
  CustomerRef: Ref.optional(),
  DepositToAccountRef: Ref,
  PaymentRefNum: z.string().optional(),
});
export type Receipt = z.infer<typeof Receipt>;

export const PurchaseResponse = z.object({ Purchase });
export const DepositResponse = z.object({ Deposit });
export const SalesReceiptResponse = z.object({ SalesReceipt: Receipt });
export const RefundReceiptResponse = z.object({ RefundReceipt: Receipt });

export const PurchaseQueryResponse = z.object({
  QueryResponse: z.object({ Purchase: z.array(Purchase).default([]) }),
});
export const DepositQueryResponse = z.object({
  QueryResponse: z.object({ Deposit: z.array(Deposit).default([]) }),
});
export const SalesReceiptQueryResponse = z.object({
  QueryResponse: z.object({ SalesReceipt: z.array(Receipt).default([]) }),
});
export const RefundReceiptQueryResponse = z.object({
  QueryResponse: z.object({ RefundReceipt: z.array(Receipt).default([]) }),
});
