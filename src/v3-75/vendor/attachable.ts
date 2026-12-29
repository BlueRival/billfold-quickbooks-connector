// The parts of Attachable that the connector reads: a file, or a note, on one or more records.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/attachable

import { RemoteId } from '@billfold/server';
import { z } from 'zod';

const Ref = z
  .object({
    IncludeOnSend: z.boolean().exactOptional(),
    EntityRef: z
      .object({ type: z.string().min(1), value: z.string().min(1) })
      .readonly()
      .exactOptional(),
  })
  .readonly();

export const Attachable = z
  .object({
    Id: RemoteId,
    SyncToken: z.string().min(1),
    /** Left out for a note without a file. */
    FileName: z.string().min(1).optional(),
    ContentType: z.string().optional(),
    Size: z.int().nonnegative().optional(),
    AttachableRef: z.array(Ref).readonly().default([]),
    TempDownloadUri: z.url({ protocol: /^https$/ }).optional(),
  })
  .readonly();
export type Attachable = z.infer<typeof Attachable>;

export const AttachableResponse = z.object({ Attachable });

// A query that finds nothing answers with an empty QueryResponse (sandbox, 2026-12-28).
export const AttachableQueryResponse = z.object({
  QueryResponse: z.object({ Attachable: z.array(Attachable).default([]) }),
});

export const UploadResponse = z.object({
  AttachableResponse: z.array(AttachableResponse),
});
