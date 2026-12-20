// The times that every QuickBooks record carries.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// Sandbox, 2026-12-19: the answer to a create has CreateTime and no LastUpdatedTime.

import { z } from 'zod';

export const MetaData = z.object({
  CreateTime: z.iso.datetime({ offset: true }),
  LastUpdatedTime: z.iso.datetime({ offset: true }).optional(),
});
export type MetaData = z.infer<typeof MetaData>;
