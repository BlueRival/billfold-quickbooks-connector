// The parts of Item that the connector reads.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item
// and checked against the sandbox on 2026-12-20: amounts and quantities come as JSON numbers.

import { z } from 'zod';
import { MetaData } from './metadata';

const Ref = z.object({ value: z.string().min(1) });

export const Item = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  Name: z.string().min(1),
  Sku: z.string().optional(),
  Description: z.string().optional(),
  PurchaseDesc: z.string().optional(),
  Active: z.boolean(),
  Type: z.string(),
  Taxable: z.boolean().optional(),
  SalesTaxIncluded: z.boolean().optional(),
  UnitPrice: z.number().optional(),
  PurchaseCost: z.number().optional(),
  TrackQtyOnHand: z.boolean().optional(),
  QtyOnHand: z.number().optional(),
  IncomeAccountRef: Ref.optional(),
  ExpenseAccountRef: Ref.optional(),
  SalesTaxCodeRef: Ref.optional(),
  PurchaseTaxCodeRef: Ref.optional(),
  MetaData,
});
export type Item = z.infer<typeof Item>;

export const ItemResponse = z.object({ Item });

// A query that finds nothing answers with an empty QueryResponse (sandbox call, 2026-12-20).
export const ItemQueryResponse = z.object({
  QueryResponse: z.object({ Item: z.array(Item).default([]) }),
});
