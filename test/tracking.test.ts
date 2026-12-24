import { RemoteId } from '@billfold/server';
import type { ListQuery } from '@billfold/server';
import type { HttpClient, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const { tracking_category: categories = {}, tracking_option: options = {} } =
  adapterOf(SETTINGS).objects;

const listCategories = async (http: HttpClient) => {
  if (categories.list === undefined) {
    throw new Error('The adapter has no list of tracking categories.');
  }
  return await categories.list(callContext(http), {});
};

const getCategory = async (http: HttpClient, id: string) => {
  if (categories.get === undefined) {
    throw new Error('The adapter has no read of a tracking category.');
  }
  return await categories.get(callContext(http), RemoteId.parse(id));
};

const listOptions = async (http: HttpClient, query: ListQuery) => {
  if (options.list === undefined) {
    throw new Error('The adapter has no list of tracking options.');
  }
  return await options.list(callContext(http), query);
};

const getOption = async (http: HttpClient, id: string) => {
  if (options.get === undefined) {
    throw new Error('The adapter has no read of a tracking option.');
  }
  return await options.get(callContext(http), RemoteId.parse(id));
};

const META = {
  CreateTime: '2026-11-13T10:25:02-08:00',
  LastUpdatedTime: '2026-11-14T09:00:00-08:00',
};
// The fields of the Class and Department pages, with invented names.
const CLASS = {
  Id: '5000000000000123',
  SyncToken: '1',
  Name: 'Retail',
  FullyQualifiedName: 'Retail',
  SubClass: false,
  Active: true,
  MetaData: META,
};
const DEPARTMENT = {
  Id: '2',
  SyncToken: '0',
  Name: 'East',
  FullyQualifiedName: 'North:East',
  SubDepartment: true,
  ParentRef: { value: '1' },
  Active: false,
  MetaData: META,
};
const found = (
  entity: string,
  ...records: readonly JsonValue[]
): JsonValue => ({
  QueryResponse: {
    [entity]: records,
    startPosition: 1,
    maxResults: records.length,
  },
  time: 'x',
});

describe('the tracking categories of QuickBooks v3-75', () => {
  const CATEGORIES = [
    { id: 'class', status: 'active', name: 'Class', kind: 'class' },
    {
      id: 'department',
      status: 'active',
      name: 'Department',
      kind: 'department',
    },
  ];

  it('are class and department, without asking QuickBooks', async () => {
    const { http, sent } = mockHttp([]);
    const result = await listCategories(http);
    expect([result.ok && result.value, sent]).toEqual([
      { items: CATEGORIES },
      [],
    ]);
  });

  it.each([0, 1])('reads the category at %i by its id', async index => {
    const { http } = mockHttp([]);
    const category = CATEGORIES[index];
    const result = await getCategory(http, category?.id ?? '');
    expect(result.ok && result.value).toEqual(category);
  });

  it('answers not_found for any other category', async () => {
    const { http } = mockHttp([]);
    const result = await getCategory(http, 'location');
    expect(result.ok || result.error.code).toBe('not_found');
  });
});

describe('the tracking options of QuickBooks v3-75', () => {
  it('lists classes, then departments, with their category and parent', async () => {
    const { http, sent } = mockHttp([
      reply(found('Class', CLASS)),
      reply(found('Department', DEPARTMENT)),
    ]);
    const first = await listOptions(http, { includeArchived: true });
    const cursor = first.ok ? first.value.nextCursor : undefined;
    const second = await listOptions(
      http,
      cursor === undefined ? {} : { cursor, includeArchived: true },
    );
    expect(cursor).toBeTypeOf('string');
    expect([first, second].map(page => page.ok && page.value.items)).toEqual([
      [
        {
          id: 'class:5000000000000123',
          version: '1',
          createdAt: '2026-11-13T18:25:02.000Z',
          updatedAt: '2026-11-14T17:00:00.000Z',
          status: 'active',
          categoryId: 'class',
          name: 'Retail',
        },
      ],
      [
        {
          id: 'department:2',
          version: '0',
          createdAt: '2026-11-13T18:25:02.000Z',
          updatedAt: '2026-11-14T17:00:00.000Z',
          status: 'archived',
          categoryId: 'department',
          name: 'East',
          parentId: 'department:1',
        },
      ],
    ]);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from Class where Active in (true, false) startposition 1 maxresults 1000',
      'select * from Department where Active in (true, false) startposition 1 maxresults 1000',
    ]);
  });

  it.each([
    ['class:7', 'class/7', { Class: CLASS }],
    ['department:2', 'department/2', { Department: DEPARTMENT }],
  ])('reads %s from %s', async (id, path, body) => {
    const { http, sent } = mockHttp([reply({ ...body, time: 'x' })]);
    const result = await getOption(http, id);
    expect([sent.map(({ url }) => url), result.ok]).toEqual([
      [`${BASE}/${path}`],
      true,
    ]);
  });

  it.each(['7', 'location:7', 'class:', 'class:7:8'])(
    'answers not_found for the id %s without asking QuickBooks',
    async id => {
      const { http, sent } = mockHttp([]);
      const result = await getOption(http, id);
      expect([result.ok || result.error.code, sent]).toEqual(['not_found', []]);
    },
  );

  it('refuses a record it cannot map', async () => {
    const record = { ...CLASS, Name: '' };
    const { http } = mockHttp([reply({ Class: record, time: 'x' })]);
    const result = await getOption(http, 'class:7');
    expect(result.ok || result.error.code).toBe('response_invalid');
  });
});
