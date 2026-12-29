// Reads records through the query language, a page at a time, and one record by its path.
// Written from https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries:
// STARTPOSITION counts from 1, MAXRESULTS is at most 1000, and filters are joined with AND.
// "Active IN (true, false)" also finds inactive list records. Sandbox calls, 2026-12-20: ">=" on
// MetaData.LastUpdatedTime includes a record changed at that very instant, which ">" leaves out,
// and a query answers with no totalCount, so a full page means there may be more. An Account's
// LastUpdatedTime is shown up to a second later than the time the filter compares: ">=" with the
// shown time leaves the account out, and half a second earlier finds it. So a list asks from one
// second earlier and drops the records shown as changed before the time asked for.

import {
  createError,
  decodeCursor,
  encodeCursor,
  err,
  ok,
} from '@billfold/server/connector';
import type {
  CallContext,
  ObjectHandler,
  Result,
} from '@billfold/server/connector';
import type { ListQuery, Page } from '@billfold/server';
import { z } from 'zod';
import type { Settings } from '../options';
import { LEFT_OUT } from './map/common';
import type { Mapped } from './map/common';
import { queryOf, readOf } from './request';

const MAX_RESULTS = 1000;
const SECOND = 1000;

/**
 * The time a query asks from: one second before the time the caller asked for. Times are kept to
 * the second, and a change made in the second that a filter names can be left out (sandbox,
 * 2026-12-20, for cdc changedSince).
 */
export const askedFrom = (since: string): string =>
  new Date(Date.parse(since) - SECOND).toISOString();

/** What a list needs of a record: the time it was last changed, when it has one. */
interface Changed {
  readonly updatedAt?: string;
}

/** One entity of a list. Its schema reads a QueryResponse into mapped records. */
export interface Entity<R extends Changed> {
  /** The name of the entity in the query language, for example `Account`. */
  readonly name: string;
  /** Whether its records have Active, so that a list can ask for inactive ones too. */
  readonly active: boolean;
  readonly schema: z.ZodType<readonly Mapped<R>[]>;
}

/** Where a list goes on: the entity, by its place in the list, and the first record to read. */
const Cursor = z.strictObject({
  v: z.literal(1),
  part: z.int().min(0),
  position: z.int().min(1),
});
type Cursor = z.infer<typeof Cursor>;

const START: Cursor = { v: 1, part: 0, position: 1 };

function cursorOf(cursor: string | undefined): Result<Cursor> {
  return cursor === undefined ? ok(START) : decodeCursor(cursor, Cursor);
}

function statementOf<R extends Changed>(
  entity: Entity<R>,
  query: ListQuery,
  position: number,
): string {
  const filters = [
    ...(query.modifiedSince === undefined
      ? []
      : [`MetaData.LastUpdatedTime >= '${askedFrom(query.modifiedSince)}'`]),
    ...(entity.active && query.includeArchived === true
      ? ['Active in (true, false)']
      : []),
  ];
  const where = filters.length === 0 ? '' : ` where ${filters.join(' and ')}`;
  const size = String(query.pageSize ?? MAX_RESULTS);
  return `select * from ${entity.name}${where} startposition ${String(position)} maxresults ${size}`;
}

/** The records less those left out, or nothing when one of them could not be mapped. */
export function mapped<R>(
  records: readonly Mapped<R>[],
): readonly R[] | undefined {
  if (records.includes(undefined)) {
    return undefined;
  }
  return records.flatMap(record =>
    record === LEFT_OUT || record === undefined ? [] : [record],
  );
}

/** The records shown as changed at or after the time asked for, or all of them. */
function changedSince<R extends Changed>(
  records: readonly R[],
  { modifiedSince }: ListQuery,
): readonly R[] {
  if (modifiedSince === undefined) {
    return records;
  }
  const since = Date.parse(modifiedSince);
  return records.filter(
    ({ updatedAt }) =>
      updatedAt === undefined || Date.parse(updatedAt) >= since,
  );
}

/** The cursor of the next page: further on in this entity, the start of the next, or none. */
function nextOf(
  at: Cursor,
  count: number,
  [{ pageSize = MAX_RESULTS }, parts]: readonly [ListQuery, number],
): string | undefined {
  if (count === pageSize) {
    return encodeCursor({ ...at, position: at.position + count });
  }
  const part = at.part + 1;
  return part < parts ? encodeCursor({ v: 1, part, position: 1 }) : undefined;
}

type List<R> = NonNullable<ObjectHandler<R, never, never>['list']>;

/** The page of the records the caller asked for, or a refusal when one could not be mapped. */
function pageFrom<R extends Changed>(
  records: readonly Mapped<R>[],
  query: ListQuery,
  nextCursor: string | undefined,
): Result<Page<R>> {
  const items = mapped(records);
  if (items === undefined) {
    return err(createError('response_invalid'));
  }
  const kept = { items: changedSince(items, query) };
  return ok(nextCursor === undefined ? kept : { ...kept, nextCursor });
}

/** Lists each entity to its end, in the order given. */
export function listOf<R extends Changed>(
  settings: Settings,
  entities: readonly Entity<R>[],
): List<R> {
  return async (ctx: CallContext, query: ListQuery) => {
    const at = cursorOf(query.cursor);
    const entity = at.ok ? entities[at.value.part] : undefined;
    if (!at.ok || entity === undefined) {
      return at.ok ? err(createError('cursor_expired')) : at;
    }
    const statement = statementOf(entity, query, at.value.position);
    const found = await ctx.http.json(
      queryOf(settings, ctx, statement),
      entity.schema,
    );
    if (!found.ok) {
      return found;
    }
    const records = found.value.value;
    const next = nextOf(at.value, records.length, [query, entities.length]);
    return pageFrom(records, query, next);
  };
}

/** The record of an answer, refused when the answer holds none that is unified. */
export function recordOf<R>(
  found: Result<{ readonly value: Mapped<R> }>,
  leftOut: 'not_found' | 'response_invalid',
): Result<R> {
  if (!found.ok) {
    return found;
  }
  const record = found.value.value;
  if (record === LEFT_OUT) {
    return err(createError(leftOut));
  }
  return record === undefined
    ? err(createError('response_invalid'))
    : ok(record);
}

/** Reads one record by its path, for example `account/7`. */
export async function readOne<R>(
  ctx: CallContext,
  {
    settings,
    path,
    operation,
    schema,
  }: {
    readonly settings: Settings;
    readonly path: string;
    readonly operation: string;
    readonly schema: z.ZodType<Mapped<R>>;
  },
): Promise<Result<R>> {
  const request = readOf(settings, ctx, { path, operation });
  const found = await ctx.http.json(request, schema);
  return recordOf(found, 'not_found');
}

/** Reads one record of an entity by its id. */
export const getOf =
  <R>({
    settings,
    entity,
    saved,
  }: {
    readonly settings: Settings;
    readonly entity: string;
    readonly saved: z.ZodType<Mapped<R>>;
  }) =>
  async (ctx: CallContext, id: string): Promise<Result<R>> =>
    await readOne(ctx, {
      settings,
      path: `${entity}/${encodeURIComponent(id)}`,
      operation: `${entity}.get`,
      schema: saved,
    });

// An IN list on Id: "Only = and IN are supported for the ID field." The page states no limit
// on its values. Sandbox calls, 2026-12-20 (billfold#141): the limit is the length of the URL,
// not the count. 500 ids (a URL of about 6,000 characters) are answered; 1,000 are refused with
// 400 and 2,000 with 414. 100 at a time stays well inside it.
const AT_ONCE = 100;
// Ids are put in a statement, so only those made of safe characters are asked for.
const SAFE_ID = /^[A-Za-z0-9-]+$/;

interface AskedById<T> {
  readonly entity: string;
  readonly ids: readonly string[];
  readonly schema: z.ZodType<readonly T[]>;
  /** Whether to find inactive list records too, which a query leaves out. */
  readonly inactive?: boolean;
}

/** The records of every query, a hundred ids at a time, or the first failure. */
export async function byIds<T>(
  ctx: CallContext,
  settings: Settings,
  { entity, ids, schema, inactive = false }: AskedById<T>,
): Promise<Result<readonly T[]>> {
  const all: T[] = [];
  const also = inactive ? ' and Active in (true, false)' : '';
  for (let start = 0; start < ids.length; start += AT_ONCE) {
    const list = ids
      .slice(start, start + AT_ONCE)
      .map(id => `'${id}'`)
      .join(', ');
    const statement = `select * from ${entity} where Id in (${list})${also} maxresults 1000`;
    const found = await ctx.http.json(
      queryOf(settings, ctx, statement),
      schema,
    );
    if (!found.ok) {
      return found;
    }
    all.push(...found.value.value);
  }
  return ok(all);
}

/** Whether a value is safe to put in a statement. */
export const isSafe = (value: string): boolean => SAFE_ID.test(value);

/** The values once each, safe to put in a statement. */
export const safe = (values: readonly string[]): readonly string[] =>
  [...new Set(values)].filter(isSafe);
