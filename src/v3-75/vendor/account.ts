// The parts of Account that the connector reads.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// and checked against the sandbox on 2026-12-20.

import { z } from 'zod';

const Ref = z.object({ value: z.string().min(1) });

export const Account = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  Name: z.string().min(1),
  AcctNum: z.string().optional(),
  Description: z.string().optional(),
  Active: z.boolean(),
  AccountType: z.string(),
  AccountSubType: z.string().optional(),
  ParentRef: Ref.optional(),
  CurrencyRef: Ref.optional(),
  MetaData: z.object({
    CreateTime: z.iso.datetime({ offset: true }),
    LastUpdatedTime: z.iso.datetime({ offset: true }),
  }),
});
export type Account = z.infer<typeof Account>;

export const AccountResponse = z.object({ Account });

// A query that finds nothing answers with an empty QueryResponse (sandbox call, 2026-12-20).
export const AccountQueryResponse = z.object({
  QueryResponse: z.object({ Account: z.array(Account).default([]) }),
});
