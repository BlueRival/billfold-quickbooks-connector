// The parts of Invoice, CreditMemo, Bill, VendorCredit, Estimate and PurchaseOrder that the connector reads.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/creditmemo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/bill
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendorcredit
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/estimate
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/purchaseorder
// and checked against the sandbox on 2026-12-20: amounts come as JSON numbers, a group line holds
// its item lines in GroupLineDetail.Line, and a description line has an Amount only when one was
// typed in. Checked on 2026-12-28: an Estimate and a PurchaseOrder have no Balance and always a status, and
// LinkedTxn names the invoices or bills that were made from them. The DueDate and ExpectedDate of a
// PurchaseOrder, which Intuit's schema has, are dropped with no error and never given.

import { z } from 'zod';
import { MetaData } from './metadata';

const Ref = z.object({ value: z.string().min(1) });

const ItemDetail = z.object({
  ItemRef: Ref.optional(),
  ClassRef: Ref.optional(),
  TaxCodeRef: Ref.optional(),
  Qty: z.number().optional(),
  UnitPrice: z.number().optional(),
  TaxInclusiveAmt: z.number().optional(),
});

/** A line that is not a group. */
export const Line = z.object({
  Id: z.string().min(1).optional(),
  Description: z.string().optional(),
  Amount: z.number().optional(),
  DetailType: z.string(),
  SalesItemLineDetail: ItemDetail.extend({
    ItemAccountRef: Ref.optional(),
  }).optional(),
  ItemBasedExpenseLineDetail: ItemDetail.optional(),
  AccountBasedExpenseLineDetail: z
    .object({
      AccountRef: Ref,
      ClassRef: Ref.optional(),
      TaxCodeRef: Ref.optional(),
      TaxInclusiveAmt: z.number().optional(),
    })
    .optional(),
  DepositLineDetail: z
    .object({
      AccountRef: Ref.optional(),
      ClassRef: Ref.optional(),
      TaxCodeRef: Ref.optional(),
    })
    .optional(),
  DiscountLineDetail: z
    .object({
      DiscountAccountRef: Ref.optional(),
      ClassRef: Ref.optional(),
      TaxCodeRef: Ref.optional(),
    })
    .optional(),
});
export type Line = z.infer<typeof Line>;

/** Any line: a group holds lines that are not groups. */
export const AnyLine = Line.extend({
  GroupLineDetail: z
    .object({ Line: z.array(Line).readonly().default([]) })
    .optional(),
});
export type AnyLine = z.infer<typeof AnyLine>;

export const Txn = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  DocNumber: z.string().optional(),
  TxnDate: z.string(),
  CurrencyRef: Ref,
  ExchangeRate: z.number().optional(),
  PrivateNote: z.string().optional(),
  GlobalTaxCalculation: z.string().optional(),
  TxnTaxDetail: z
    .object({ TxnTaxCodeRef: Ref.optional(), TotalTax: z.number().optional() })
    .optional(),
  TotalAmt: z.number(),
  ClassRef: Ref.optional(),
  DepartmentRef: Ref.optional(),
  Line: z.array(AnyLine).readonly().default([]),
  MetaData,
});
export type Txn = z.infer<typeof Txn>;

/** A transaction that is in the books. */
const Booked = Txn.extend({ Balance: z.number() });
export type Booked = z.infer<typeof Booked>;

export const Invoice = Booked.extend({
  CustomerRef: Ref,
  DueDate: z.string().optional(),
});
export type Invoice = z.infer<typeof Invoice>;

export const CreditMemo = Booked.extend({
  CustomerRef: Ref,
  RemainingCredit: z.number().optional(),
});
export type CreditMemo = z.infer<typeof CreditMemo>;

export const Bill = Booked.extend({
  VendorRef: Ref,
  DueDate: z.string().optional(),
});
export type Bill = z.infer<typeof Bill>;

export const VendorCredit = Booked.extend({ VendorRef: Ref });
export type VendorCredit = z.infer<typeof VendorCredit>;

export const Estimate = Txn.extend({
  CustomerRef: Ref,
  TxnStatus: z.string(),
  ExpirationDate: z.string().optional(),
  LinkedTxn: z
    .array(z.object({ TxnType: z.string() }))
    .readonly()
    .default([]),
});
export type Estimate = z.infer<typeof Estimate>;

export const PurchaseOrder = Txn.extend({
  VendorRef: Ref,
  POStatus: z.string(),
});
export type PurchaseOrder = z.infer<typeof PurchaseOrder>;

// A query that finds nothing answers with an empty QueryResponse (sandbox call, 2026-12-20).
export const InvoiceQueryResponse = z.object({
  QueryResponse: z.object({ Invoice: z.array(Invoice).default([]) }),
});
export const CreditMemoQueryResponse = z.object({
  QueryResponse: z.object({ CreditMemo: z.array(CreditMemo).default([]) }),
});
export const BillQueryResponse = z.object({
  QueryResponse: z.object({ Bill: z.array(Bill).default([]) }),
});
export const VendorCreditQueryResponse = z.object({
  QueryResponse: z.object({
    VendorCredit: z.array(VendorCredit).default([]),
  }),
});
export const EstimateQueryResponse = z.object({
  QueryResponse: z.object({ Estimate: z.array(Estimate).default([]) }),
});
export const PurchaseOrderQueryResponse = z.object({
  QueryResponse: z.object({
    PurchaseOrder: z.array(PurchaseOrder).default([]),
  }),
});

export const InvoiceResponse = z.object({ Invoice });
export const CreditMemoResponse = z.object({ CreditMemo });
export const BillResponse = z.object({ Bill });
export const VendorCreditResponse = z.object({ VendorCredit });
export const EstimateResponse = z.object({ Estimate });
export const PurchaseOrderResponse = z.object({ PurchaseOrder });
