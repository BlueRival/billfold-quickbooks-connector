// Lists deleted transactions from Change Data Capture.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/changedatacapture:
// GET cdc with entities and changedSince; "Look-back time can be up to 30 days"; "A given CDC
// request returns a maximum of 1000 objects". The page names no way to go on past that cap, and
// a sandbox call on 2026-12-20 sent 1002 objects in one answer, with totalCount 1002. So one
// request answers for one entity, and an answer that may have been cut short is refused rather
// than passed on as complete: one whose totalCount is above what it holds, or one without a
// totalCount that holds the full 1000. changedSince leaves out a change made in the second it
// names (sandbox, 2026-12-20), so it is sent one second early.

import { createError, err, ok } from '@billfold/server/connector';
import type { CallContext, ObjectHandler } from '@billfold/server/connector';
import { DeletedRecord, RemoteId } from '@billfold/server';
import type { Settings } from '../options';
import { utc } from './map/common';
import { askedFrom } from './reads';
import { readOf } from './request';
import { cdcResponseOf } from './vendor/cdc';
import type { Changes } from './vendor/cdc';

const CAP = 1000;

type ListDeleted = NonNullable<
  ObjectHandler<never, never, never>['listDeleted']
>;

function isComplete({ records, totalCount }: Changes): boolean {
  return totalCount === undefined
    ? records.length < CAP
    : totalCount <= records.length;
}

const deletedFrom = ({ records }: Changes): readonly DeletedRecord[] =>
  records
    .filter(({ status }) => status === 'Deleted')
    .map(({ Id, MetaData }) =>
      DeletedRecord.parse({ id: Id, deletedAt: utc(MetaData.LastUpdatedTime) }),
    );

/** Lists the deleted records of one entity, for example `Invoice`. */
export function deletedOf(settings: Settings, entity: string): ListDeleted {
  const schema = cdcResponseOf(entity);
  return async (ctx: CallContext, { since }) => {
    const request = readOf(settings, ctx, { path: 'cdc', operation: 'cdc' });
    const found = await ctx.http.json(
      {
        ...request,
        query: {
          ...request.query,
          entities: entity,
          changedSince: askedFrom(since),
        },
      },
      schema,
    );
    if (!found.ok) {
      return found;
    }
    return isComplete(found.value.value)
      ? ok({ items: deletedFrom(found.value.value) })
      : err(createError('response_invalid'));
  };
}

/** Lists the deleted records of several entities. An id gets the prefix that is given with the entity. */
export function deletedOfAll(
  settings: Settings,
  entities: readonly (readonly [prefix: string, entity: string])[],
): ListDeleted {
  return async (ctx, query) => {
    const items: DeletedRecord[] = [];
    for (const [prefix, entity] of entities) {
      const page = await deletedOf(settings, entity)(ctx, query);
      if (!page.ok) {
        return page;
      }
      const own = page.value.items.map(deleted => ({
        ...deleted,
        id: RemoteId.parse(`${prefix}:${deleted.id}`),
      }));
      items.push(...own);
    }
    return ok({ items });
  };
}
