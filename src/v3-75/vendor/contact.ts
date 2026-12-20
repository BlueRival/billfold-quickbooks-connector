// The parts of Customer and Vendor that the connector reads.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/customer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendor
// and checked against the sandbox on 2026-12-20.

import { z } from 'zod';

export const PhysicalAddress = z.object({
  Line1: z.string().optional(),
  Line2: z.string().optional(),
  Line3: z.string().optional(),
  City: z.string().optional(),
  CountrySubDivisionCode: z.string().optional(),
  PostalCode: z.string().optional(),
  Country: z.string().optional(),
});
export type PhysicalAddress = z.infer<typeof PhysicalAddress>;

/** The fields that Customer and Vendor share. */
export const NameRecord = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  DisplayName: z.string().min(1),
  GivenName: z.string().optional(),
  FamilyName: z.string().optional(),
  CompanyName: z.string().optional(),
  PrimaryEmailAddr: z.object({ Address: z.string() }).optional(),
  PrimaryPhone: z.object({ FreeFormNumber: z.string() }).optional(),
  WebAddr: z.object({ URI: z.string() }).optional(),
  BillAddr: PhysicalAddress.optional(),
  CurrencyRef: z.object({ value: z.string().min(1) }).optional(),
  Active: z.boolean(),
  MetaData: z.object({
    CreateTime: z.iso.datetime({ offset: true }),
    LastUpdatedTime: z.iso.datetime({ offset: true }),
  }),
});
export type NameRecord = z.infer<typeof NameRecord>;

export const Customer = NameRecord.extend({
  ShipAddr: PhysicalAddress.optional(),
});
export type Customer = z.infer<typeof Customer>;

export const Vendor = NameRecord;
export type Vendor = z.infer<typeof Vendor>;

// A query that finds nothing answers with an empty QueryResponse (sandbox call, 2026-12-20).
export const CustomerQueryResponse = z.object({
  QueryResponse: z.object({ Customer: z.array(Customer).default([]) }),
});
export const VendorQueryResponse = z.object({
  QueryResponse: z.object({ Vendor: z.array(Vendor).default([]) }),
});
export const CustomerResponse = z.object({ Customer });
export const VendorResponse = z.object({ Vendor });
