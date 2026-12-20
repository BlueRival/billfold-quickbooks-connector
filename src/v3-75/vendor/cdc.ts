// The parts of a Change Data Capture answer that the connector reads.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/changedatacapture
// and checked against the sandbox on 2026-12-20: a deleted record comes as a stub with status
// "Deleted", its Id, and MetaData.LastUpdatedTime set to when it was deleted. A record that still
// exists comes in full, without status. An entity with no changes is left out of its QueryResponse.

import { z } from 'zod';

const Changed = z.object({
  Id: z.string().min(1),
  status: z.string().optional(),
  MetaData: z.object({ LastUpdatedTime: z.iso.datetime({ offset: true }) }),
});
export type Changed = z.infer<typeof Changed>;

/** The changed records of one entity, and the total the answer says there are. */
export interface Changes {
  readonly records: readonly Changed[];
  readonly totalCount: number | undefined;
}

// A QueryResponse holds the records of each entity asked for under its name, beside
// startPosition, maxResults and totalCount.
const Part = z.record(
  z.string(),
  z.union([z.array(Changed).readonly(), z.int().min(0)]),
);

/** Reads the answer to a request for one entity, for example `Invoice`. */
export function cdcResponseOf(entity: string): z.ZodType<Changes> {
  return z
    .object({
      CDCResponse: z
        .array(z.object({ QueryResponse: z.array(Part).readonly() }))
        .length(1)
        .readonly(),
    })
    .transform(({ CDCResponse }) => {
      const parts = CDCResponse.flatMap(({ QueryResponse }) => QueryResponse);
      const records = parts.flatMap(part => {
        const found = part[entity];
        return typeof found === 'object' ? found : [];
      });
      const totals = parts.flatMap(({ totalCount }) =>
        typeof totalCount === 'number' ? [totalCount] : [],
      );
      return { records, totalCount: totals[0] };
    });
}
