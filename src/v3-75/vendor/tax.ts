// The parts of TaxCode and TaxRate that the connector reads.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxcode
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/taxrate
// - Intuit's Finance.xsd (TaxRateDetail, TaxTypeApplicablityEnum: TaxOnAmount, TaxOnAmountPlusTax,
//   TaxOnTax)
// Sandbox calls, 2026-12-20: the pseudo codes TAX, NON and CustomSalesTax have no SyncToken, Active
// or rate lists; a rate list is always an object holding TaxRateDetail, which may be empty.

import { z } from 'zod';
import { MetaData } from './metadata';

const Detail = z.object({
  TaxRateRef: z.object({ value: z.string().min(1) }),
  TaxTypeApplicable: z.string().optional(),
  TaxOrder: z.number().default(0),
});
export type Detail = z.infer<typeof Detail>;

const RateList = z
  .object({ TaxRateDetail: z.array(Detail).readonly().default([]) })
  .transform(({ TaxRateDetail }) => TaxRateDetail);

export const TaxCode = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1).optional(),
  Name: z.string().min(1),
  Active: z.boolean().default(true),
  Taxable: z.boolean().optional(),
  TaxGroup: z.boolean().optional(),
  SalesTaxRateList: RateList.optional(),
  PurchaseTaxRateList: RateList.optional(),
  MetaData,
});
export type TaxCode = z.infer<typeof TaxCode>;

export const TaxRate = z.object({
  Id: z.string().min(1),
  RateValue: z.number().optional(),
  AgencyRef: z.object({ value: z.string().min(1) }).optional(),
});
export type TaxRate = z.infer<typeof TaxRate>;

export const TaxCodeQueryResponse = z.object({
  QueryResponse: z.object({ TaxCode: z.array(TaxCode).readonly().default([]) }),
});
export const TaxRateQueryResponse = z.object({
  QueryResponse: z.object({ TaxRate: z.array(TaxRate).readonly().default([]) }),
});
