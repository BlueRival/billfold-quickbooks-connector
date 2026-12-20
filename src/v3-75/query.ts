// Lists one entity through the query language, a page at a time.
// Written from https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries:
// STARTPOSITION counts from 1, MAXRESULTS is at most 1000, and filters are joined with AND.
// "Active IN (true, false)" also finds inactive list records. A query answers with no totalCount
// (sandbox call, 2026-12-20), so a full page means there may be more.

import {
  createError,
  decodeCursor,
  encodeCursor,
  err,
  ok,
} from 'billfold/connector';
import type { CallContext, ObjectHandler } from 'billfold/connector';
import type { ListQuery, Page } from 'billfold';
import { z } from 'zod';
import type { Settings } from '../options';
import { classify } from './classify';
import { queryOf } from './request';

const MAX_RESULTS = 1000;

const Cursor = z.strictObject({ v: z.literal(1), position: z.int().min(1) });

function positionOf(
  cursor: string | undefined,
): ReturnType<typeof decodeCursor<number>> {
  if (cursor === undefined) {
    return ok(1);
  }
  const found = decodeCursor(cursor, Cursor);
  return found.ok ? ok(found.value.position) : found;
}

function statementOf(
  entity: string,
  query: ListQuery,
  position: number,
): string {
  const filters = [
    ...(query.modifiedSince === undefined
      ? []
      : [`MetaData.LastUpdatedTime > '${query.modifiedSince}'`]),
    ...(query.includeArchived === true ? ['Active in (true, false)'] : []),
  ];
  const where = filters.length === 0 ? '' : ` where ${filters.join(' and ')}`;
  const size = query.pageSize ?? MAX_RESULTS;
  return `select * from ${entity}${where} startposition ${String(position)} maxresults ${String(size)}`;
}

/** The unified records, or nothing when one of them has no unified equivalent. */
function mapAll<V, R>(
  records: readonly V[],
  map: (record: V) => R | undefined,
): readonly R[] | undefined {
  const items = records.flatMap(record => {
    const item = map(record);
    return item === undefined ? [] : [item];
  });
  return items.length === records.length ? items : undefined;
}

export interface Entity<V, R> {
  /** The name of the entity in the query language, for example `Account`. */
  readonly name: string;
  /** Reads the records out of a QueryResponse. */
  readonly schema: z.ZodType<readonly V[]>;
  readonly map: (record: V) => R | undefined;
}

type List<R> = NonNullable<ObjectHandler<R, never, never>['list']>;

export function listOf<V, R>(
  settings: Settings,
  entity: Entity<V, R>,
): List<R> {
  return async (ctx: CallContext, query: ListQuery) => {
    const position = positionOf(query.cursor);
    if (!position.ok) {
      return position;
    }
    const statement = statementOf(entity.name, query, position.value);
    const found = await ctx.http.json(
      queryOf(settings, ctx, statement),
      entity.schema,
      classify,
    );
    if (!found.ok) {
      return found;
    }
    const records = found.value.value;
    const items = mapAll(records, entity.map);
    if (items === undefined) {
      return err(createError('response_invalid'));
    }
    const next = position.value + records.length;
    const isFull = records.length === (query.pageSize ?? MAX_RESULTS);
    const page: Page<R> = isFull
      ? { items, nextCursor: encodeCursor({ v: 1, position: next }) }
      : { items };
    return ok(page);
  };
}
