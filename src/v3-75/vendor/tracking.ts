// The parts of Class and Department that the connector reads. Both have the same fields.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/class
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/department

import { z } from 'zod';
import { MetaData } from './metadata';

export const Segment = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  Name: z.string().min(1),
  ParentRef: z.object({ value: z.string().min(1) }).optional(),
  Active: z.boolean(),
  // Left out of the answer to a new department (sandbox, 2026-12-27).
  MetaData: MetaData.optional(),
});
export type Segment = z.infer<typeof Segment>;

export const ClassResponse = z.object({ Class: Segment });
export const DepartmentResponse = z.object({ Department: Segment });
// A query that finds nothing answers with an empty QueryResponse (sandbox call, 2026-12-20).
export const ClassQueryResponse = z.object({
  QueryResponse: z.object({ Class: z.array(Segment).default([]) }),
});
export const DepartmentQueryResponse = z.object({
  QueryResponse: z.object({ Department: z.array(Segment).default([]) }),
});
