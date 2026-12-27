// The parts of Purchase and Deposit that the connector reads.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchase
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/deposit
// and checked against the sandbox on 2026-12-27. Both hold every kind of money that goes out or
// comes in, so a line can be of any kind.

import { z } from 'zod';
import { MetaData } from './metadata';

const Ref = z.object({ value: z.string().min(1) });
const Entity = Ref.extend({ type: z.string().optional() });

const Txn = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  TxnDate: z.string(),
  CurrencyRef: Ref,
  ExchangeRate: z.number().optional(),
  PrivateNote: z.string().optional(),
  TotalAmt: z.number(),
  MetaData,
});
export type Txn = z.infer<typeof Txn>;

export const Purchase = Txn.extend({
  AccountRef: Ref.optional(),
  // True when a credit card is given money back.
  Credit: z.boolean().optional(),
  EntityRef: Entity.optional(),
  DocNumber: z.string().optional(),
  Line: z
    .array(
      z.object({
        AccountBasedExpenseLineDetail: z
          .object({ AccountRef: Ref.optional() })
          .optional(),
      }),
    )
    .readonly()
    .default([]),
});
export type Purchase = z.infer<typeof Purchase>;

export const Deposit = Txn.extend({
  DepositToAccountRef: Ref.optional(),
  Line: z
    .array(
      z.object({
        DepositLineDetail: z
          .object({
            AccountRef: Ref.optional(),
            Entity: Entity.optional(),
            CheckNum: z.string().optional(),
          })
          .optional(),
      }),
    )
    .readonly()
    .default([]),
});
export type Deposit = z.infer<typeof Deposit>;

export const PurchaseResponse = z.object({ Purchase });
export const DepositResponse = z.object({ Deposit });
export const PurchaseQueryResponse = z.object({
  QueryResponse: z.object({ Purchase: z.array(Purchase).default([]) }),
});
export const DepositQueryResponse = z.object({
  QueryResponse: z.object({ Deposit: z.array(Deposit).default([]) }),
});
