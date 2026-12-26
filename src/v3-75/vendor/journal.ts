// The parts of JournalEntry that the connector reads.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry
// and checked against the sandbox on 2026-12-20: amounts come as JSON numbers, and a line names
// a customer, vendor or employee in Entity.

import { z } from 'zod';
import { MetaData } from './metadata';

const Ref = z.object({ value: z.string().min(1) });

export const Line = z.object({
  Id: z.string().min(1).optional(),
  Description: z.string().optional(),
  Amount: z.number().optional(),
  DetailType: z.string(),
  JournalEntryLineDetail: z
    .object({
      PostingType: z.string(),
      AccountRef: Ref,
      ClassRef: Ref.optional(),
      DepartmentRef: Ref.optional(),
      TaxCodeRef: Ref.optional(),
      TaxAmount: z.number().optional(),
      Entity: z
        .object({
          Type: z.enum(['Customer', 'Vendor', 'Employee']),
          EntityRef: Ref,
        })
        .optional(),
    })
    .optional(),
});
export type Line = z.infer<typeof Line>;

export const JournalEntry = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  DocNumber: z.string().optional(),
  TxnDate: z.string(),
  CurrencyRef: Ref,
  ExchangeRate: z.number().optional(),
  PrivateNote: z.string().optional(),
  Line: z.array(Line).readonly().default([]),
  // The payments that were used for the entry (sandbox, 2026-12-26).
  LinkedTxn: z
    .array(z.object({ TxnId: z.string().min(1), TxnType: z.string() }))
    .readonly()
    .default([]),
  MetaData,
});
export type JournalEntry = z.infer<typeof JournalEntry>;

export const JournalEntryQueryResponse = z.object({
  QueryResponse: z.object({
    JournalEntry: z.array(JournalEntry).default([]),
  }),
});
export const JournalEntryResponse = z.object({ JournalEntry });
