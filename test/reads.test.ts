import type { ListQuery } from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import { Instant } from '@billfold/server';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { listOf } from '../../../connectors/quickbooks/src/v3-75/reads';
import type { Entity } from '../../../connectors/quickbooks/src/v3-75/reads';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

interface Row {
  readonly id: string;
  readonly updatedAt?: string;
}

// A record is an id and the time it was last changed, which may be missing.
const Rows = z
  .strictObject({
    QueryResponse: z.strictObject({
      Row: z
        .array(
          z.strictObject({ id: z.string(), updatedAt: z.string().optional() }),
        )
        .optional(),
    }),
  })
  .transform(({ QueryResponse }): readonly Row[] =>
    (QueryResponse.Row ?? []).map(({ id, updatedAt }) =>
      updatedAt === undefined ? { id } : { id, updatedAt },
    ),
  );

const ROWS: Entity<Row> = { name: 'Row', active: false, schema: Rows };

async function listed(query: ListQuery, rows: readonly JsonValue[]) {
  const { http, sent } = mockHttp([reply({ QueryResponse: { Row: rows } })]);
  const list = listOf(SETTINGS, [ROWS]);
  const result = await list(callContext(http), query);
  const statements = sent.map(({ query: q }) => q?.['query']);
  return { result, statements };
}

const SINCE = Instant.parse('2026-11-01T00:00:00.500Z');

describe('a list of changed records', () => {
  it('asks from one second earlier, because a shown time can be later than the one compared', async () => {
    const { statements } = await listed({ modifiedSince: SINCE }, []);
    expect(statements).toEqual([
      "select * from Row where MetaData.LastUpdatedTime >= '2026-10-31T23:59:59.500Z'" +
        ' startposition 1 maxresults 1000',
    ]);
  });

  it('keeps records changed at or after the time, and drops earlier ones', async () => {
    const rows = [
      { id: 'before', updatedAt: '2026-11-01T00:00:00.000Z' },
      { id: 'at', updatedAt: SINCE },
      { id: 'after', updatedAt: '2026-10-31T17:00:01-08:00' },
      { id: 'unknown' },
    ];
    const { result } = await listed({ modifiedSince: SINCE }, rows);
    expect(result.ok && result.value.items.map(({ id }) => id)).toEqual([
      'at',
      'after',
      'unknown',
    ]);
  });

  it('goes on after a full page, even when records were dropped from it', async () => {
    const rows = [
      { id: 'before', updatedAt: '2026-10-31T23:59:59.900Z' },
      { id: 'at', updatedAt: SINCE },
    ];
    const { result } = await listed(
      { modifiedSince: SINCE, pageSize: 2 },
      rows,
    );
    expect(result.ok && result.value.items.length).toBe(1);
    expect(result.ok && result.value.nextCursor).toEqual(expect.any(String));
  });

  it('drops nothing when no time is asked for', async () => {
    const rows = [{ id: 'old', updatedAt: '2001-01-01T00:00:00.000Z' }];
    const { result } = await listed({}, rows);
    expect(result.ok && result.value.items).toEqual(rows);
  });
});
