import {
  RemoteId,
  TrackingOptionCreate,
  TrackingOptionUpdate,
} from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { trackingWrites } from '../src/v3-75/tracking-writes';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { create, update } = trackingWrites(SETTINGS);

// Shaped as the sandbox answered on 2026-12-27, with invented names.
const record = (fields: Readonly<Record<string, JsonValue>> = {}) => ({
  Id: '7',
  SyncToken: '4',
  Name: 'East',
  Active: true,
  MetaData: { CreateTime: '2026-11-13T10:25:02-08:00' },
  ...fields,
});
const CLASS = reply({ Class: record() });
const DEPARTMENT = reply({ Department: record() });
const ARCHIVED = reply({
  Class: record({ Name: 'East (deleted)', Active: false }),
});
const fault = (code: string) =>
  reply({ Fault: { Error: [{ code, element: '' }] } }, 400);

type Wrote = Awaited<ReturnType<NonNullable<typeof create>>>;

/** The code or the reason of a refusal with its fields, and the bodies that were sent. */
const outcomeOf = (found: Wrote, sent: ReturnType<typeof mockHttp>['sent']) => [
  found.ok ? 'ok' : (found.error.reason ?? found.error.code),
  found.ok ? [] : (found.error.issues ?? []).map(({ path }) => path),
  sent.flatMap(({ body }) => (body?.kind === 'json' ? [body.value] : [])),
];

const made = async (input: object, answers: readonly HttpResponse[]) => {
  const { http, sent } = mockHttp(answers);
  const parsed = TrackingOptionCreate.parse({
    categoryId: 'class',
    name: 'East',
    ...input,
  });
  const found = await create?.(callContext(http), parsed, {});
  return found === undefined ? [] : outcomeOf(found, sent);
};

const changed = async (
  changes: object,
  answers: readonly HttpResponse[],
  {
    id = 'class:7',
    ...options
  }: { readonly id?: string; readonly expectedVersion?: string } = {},
) => {
  const { http, sent } = mockHttp(answers);
  const found = await update?.(
    callContext(http),
    RemoteId.parse(id),
    TrackingOptionUpdate.parse(changes),
    options,
  );
  return found === undefined ? [] : outcomeOf(found, sent);
};

describe('a new class or department', () => {
  it.each([
    ['class', CLASS],
    ['department', DEPARTMENT],
  ])('is made as a %s', async (categoryId, answer) => {
    expect(await made({ categoryId }, [answer])).toEqual([
      'ok',
      [],
      [{ Name: 'East' }],
    ]);
  });

  // Sandbox, 2026-12-27: only the answer to a new department leaves the times out.
  it('is given back when the answer has no times', async () => {
    const { MetaData: _times, ...untimed } = record();
    const { http } = mockHttp([reply({ Department: untimed })]);
    const input = TrackingOptionCreate.parse({
      categoryId: 'department',
      name: 'East',
    });
    expect(await create?.(callContext(http), input, {})).toEqual({
      ok: true,
      value: {
        id: 'department:7',
        version: '4',
        status: 'active',
        categoryId: 'department',
        name: 'East',
      },
    });
  });

  it.each([
    ['a colon in its name', { name: 'North:East' }, [], ['name']],
    ['another category', { categoryId: 'location' }, [], ['categoryId']],
    [
      'a parent of the other category',
      { parentId: 'department:7' },
      [],
      ['parentId'],
    ],
    [
      'a parent that is not there',
      { parentId: 'class:9' },
      [fault('610')],
      ['parentId'],
    ],
  ])('is refused with %s', async (_name, input, answers, paths) => {
    expect(await made(input, answers)).toEqual(['other', paths, []]);
  });
});

describe('a change of a class or department', () => {
  it('sends the name that it has when that does not change', async () => {
    expect(
      await changed({ parentId: 'class:8' }, [CLASS, CLASS, CLASS]),
    ).toEqual([
      'ok',
      [],
      [
        {
          Id: '7',
          SyncToken: '4',
          sparse: true,
          Name: 'East',
          ParentRef: { value: '8' },
        },
      ],
    ]);
  });

  it('is of the version that the host expects', async () => {
    const options = { expectedVersion: '3' };
    expect(
      await changed({ name: 'West' }, [CLASS, fault('5010')], options),
    ).toMatchObject(['conflict', [], [{ SyncToken: '3', Name: 'West' }]]);
  });

  it('restores one that is archived, with a new name', async () => {
    const changes = { name: 'West', status: 'active' };
    expect(await changed(changes, [ARCHIVED, CLASS])).toMatchObject([
      'ok',
      [],
      [{ Name: 'West', Active: true }],
    ]);
  });

  it.each([
    [
      'one that stays archived',
      { name: 'West' },
      [ARCHIVED],
      'record_inactive',
    ],
    [
      'one that stays archived, with a new parent',
      { parentId: 'class:8' },
      [ARCHIVED],
      'record_inactive',
    ],
    [
      'one that is archived again',
      { name: 'West', status: 'archived' },
      [ARCHIVED],
      'record_inactive',
    ],
    ['one that is not there', { name: 'West' }, [fault('610')], 'not_found'],
    ['a name with a colon', { name: 'A:B' }, [CLASS], 'other'],
    [
      'a class with others under it',
      { status: 'archived' },
      [CLASS, fault('800')],
      'record_in_use',
    ],
  ])('refuses %s', async (_name, changes, answers, code) => {
    expect((await changed(changes, answers))[0]).toBe(code);
  });

  it('leaves one that is archived already as it is', async () => {
    const [found] = await changed({ status: 'archived' }, [ARCHIVED, ARCHIVED]);
    expect(found).toBe('ok');
  });

  it.each([
    ['2010', 'record_in_use'],
    ['6240', 'duplicate_name'],
  ])('reads fault %s of an archived department as %s', async (code, reason) => {
    const id = 'department:7';
    const answers = [DEPARTMENT, fault(code)];
    const [found] = await changed({ status: 'archived' }, answers, { id });
    expect(found).toBe(reason);
  });

  it('answers not_found for an id of another kind', async () => {
    const id = 'location:7';
    expect(await changed({ name: 'West' }, [], { id })).toEqual([
      'not_found',
      [],
      [],
    ]);
  });
});
