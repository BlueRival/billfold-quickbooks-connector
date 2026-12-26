import type {
  AccountCreate,
  AccountUpdate,
  ListQuery,
  UpdateOptions,
} from '@billfold/server';
import type {
  HttpClient,
  HttpRequest,
  JsonValue,
} from '@billfold/server/connector';
import { RemoteId } from '@billfold/server';
import { encodeCursor } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const accounts = adapterOf(SETTINGS).objects.account ?? {};

const list = async (http: HttpClient, query: ListQuery) => {
  if (accounts.list === undefined) {
    throw new Error('The adapter has no list of accounts.');
  }
  return await accounts.list(callContext(http), query);
};

const get = async (http: HttpClient, id: string) => {
  if (accounts.get === undefined) {
    throw new Error('The adapter has no read of an account.');
  }
  return await accounts.get(callContext(http), RemoteId.parse(id));
};

// The fields as the sandbox returned them on 2026-12-20, with invented names.
const RECORD = {
  Id: '81',
  SyncToken: '2',
  Name: 'Flour',
  AcctNum: '1300',
  Description: 'Stock on hand',
  Active: true,
  SubAccount: true,
  ParentRef: { value: '12' },
  FullyQualifiedName: 'Stock:Flour',
  Classification: 'Asset',
  AccountType: 'Other Current Asset',
  AccountSubType: 'Inventory',
  CurrentBalance: 0,
  CurrencyRef: { value: 'USD', name: 'United States Dollar' },
  MetaData: {
    CreateTime: '2026-11-13T10:25:02-08:00',
    LastUpdatedTime: '2026-11-14T09:00:00-08:00',
  },
  domain: 'QBO',
  sparse: false,
};
const BARE = {
  Id: '7',
  SyncToken: '0',
  Name: 'Rent',
  Active: false,
  AccountType: 'Expense',
  AccountSubType: 'RentOrLeaseOfBuildings',
  MetaData: {
    CreateTime: '2026-11-13T10:25:02-08:00',
    LastUpdatedTime: '2026-11-13T10:25:02-08:00',
  },
};
const found = (...records: readonly JsonValue[]): JsonValue => ({
  QueryResponse: {
    Account: records,
    startPosition: 1,
    maxResults: records.length,
  },
  time: '2026-12-19T16:44:55.332-08:00',
});
const listOf = async (query: object, ...replies: readonly JsonValue[]) => {
  const { http, sent } = mockHttp(replies.map(body => reply(body)));
  const result = await list(http, query);
  return { result, statements: sent.map(({ query: q }) => q?.['query']) };
};

describe('the accounts of QuickBooks v3-75', () => {
  it('maps every field it reads', async () => {
    const { result } = await listOf({}, found(RECORD, BARE));
    expect(result.ok && result.value.items).toEqual([
      {
        id: '81',
        version: '2',
        createdAt: '2026-11-13T18:25:02.000Z',
        updatedAt: '2026-11-14T17:00:00.000Z',
        status: 'active',
        code: '1300',
        name: 'Flour',
        description: 'Stock on hand',
        type: 'inventory',
        currency: 'USD',
        parentId: '12',
      },
      {
        id: '7',
        version: '0',
        createdAt: '2026-11-13T18:25:02.000Z',
        updatedAt: '2026-11-13T18:25:02.000Z',
        status: 'archived',
        name: 'Rent',
        type: 'expense',
      },
    ]);
  });

  it.each([
    ['Bank', 'Checking', 'bank'],
    ['Accounts Receivable', 'AccountsReceivable', 'accounts_receivable'],
    ['Other Current Asset', 'PrepaidExpenses', 'current_asset'],
    ['Fixed Asset', 'Vehicles', 'fixed_asset'],
    ['Other Asset', 'Goodwill', 'non_current_asset'],
    ['Accounts Payable', 'AccountsPayable', 'accounts_payable'],
    ['Credit Card', 'CreditCard', 'credit_card'],
    ['Other Current Liability', 'GlobalTaxPayable', 'current_liability'],
    ['Long Term Liability', 'NotesPayable', 'non_current_liability'],
    ['Equity', 'RetainedEarnings', 'equity'],
    ['Income', 'ServiceFeeIncome', 'income'],
    ['Other Income', 'InterestEarned', 'other_income'],
    ['Cost of Goods Sold', 'SuppliesMaterialsCogs', 'cost_of_sales'],
    ['Expense', 'Travel', 'expense'],
    ['Other Expense', 'Depreciation', 'other_expense'],
  ])(
    'maps the type %s (%s) to %s',
    async (AccountType, AccountSubType, type) => {
      const { result } = await listOf(
        {},
        found({ ...BARE, AccountType, AccountSubType }),
      );
      expect(result.ok && result.value.items[0]?.type).toBe(type);
    },
  );

  it('leaves out an account whose type has no unified type, and goes on after a full page', async () => {
    const record = {
      ...BARE,
      Id: '8',
      AccountType: 'Non-Posting',
      AccountSubType: 'PurchaseOrderAccount',
    };
    const listed = await listOf({ pageSize: 2 }, found(BARE, record));
    const { http } = mockHttp([reply({ Account: record, time: 'x' })]);
    const read = await get(http, '8');
    const page = listed.result.ok ? listed.result.value : undefined;
    expect(page?.items.map(({ id }) => id)).toEqual([BARE.Id]);
    expect(page?.nextCursor).toBeTypeOf('string');
    expect(read.ok || read.error.code).toBe('not_found');
  });

  it('asks for active accounts, a full page at a time', async () => {
    const { statements } = await listOf({}, found());
    expect(statements).toEqual([
      'select * from Account startposition 1 maxresults 1000',
    ]);
  });

  it('adds what the query asks for', async () => {
    const query = {
      modifiedSince: '2026-11-01T00:00:00.000Z',
      includeArchived: true,
      pageSize: 50,
    };
    const { statements } = await listOf(query, found());
    expect(statements).toEqual([
      "select * from Account where MetaData.LastUpdatedTime >= '2026-10-31T23:59:59.000Z'" +
        ' and Active in (true, false) startposition 1 maxresults 50',
    ]);
  });

  it('goes on after a full page, and stops after a short one', async () => {
    const first = await listOf({ pageSize: 2 }, found(RECORD, BARE));
    const cursor = first.result.ok ? first.result.value.nextCursor : undefined;
    const second = await listOf({ pageSize: 2, cursor }, found(BARE));
    expect(second.statements).toEqual([
      'select * from Account startposition 3 maxresults 2',
    ]);
    expect(second.result.ok && second.result.value).toEqual({
      items: [expect.objectContaining({ id: '7' })],
    });
  });

  it('gives an empty page when nothing matches', async () => {
    const { result } = await listOf({}, { QueryResponse: {}, time: 'x' });
    expect(result.ok && result.value).toEqual({ items: [] });
  });

  it('refuses a cursor it did not make', async () => {
    const cursor = encodeCursor({ v: 9 });
    const { result, statements } = await listOf({ cursor });
    expect([result.ok || result.error.code, statements]).toEqual([
      'cursor_expired',
      [],
    ]);
  });

  it('reads one account by its id', async () => {
    const { http, sent } = mockHttp([reply({ Account: BARE, time: 'x' })]);
    const result = await get(http, '7');
    expect(sent.map(({ url, query }) => ({ url, query }))).toEqual([
      { url: `${BASE}/account/7`, query: { minorversion: '75' } },
    ]);
    expect(result.ok && result.value.name).toBe('Rent');
  });

  it('hands on a failure of a read or a list', async () => {
    const fault = {
      Fault: { Error: [{ code: '610' }], type: 'ValidationFault' },
    };
    const { http } = mockHttp([reply(fault, 400), reply(fault, 400)]);
    const read = await get(http, '9');
    const listed = await list(http, {});
    expect([read, listed].map(one => one.ok || one.error.code)).toEqual([
      'not_found',
      'not_found',
    ]);
  });
});

const create = async (http: HttpClient, input: AccountCreate) => {
  if (accounts.create === undefined) {
    throw new Error('The adapter has no create of an account.');
  }
  return await accounts.create(callContext(http), input);
};

const update = async (
  http: HttpClient,
  changes: AccountUpdate,
  options: UpdateOptions = {},
) => {
  if (accounts.update === undefined) {
    throw new Error('The adapter has no update of an account.');
  }
  return await accounts.update(
    callContext(http),
    RemoteId.parse('81'),
    changes,
    options,
  );
};

const saved = reply({ Account: RECORD, time: 'x' });
// The parent an input names, as a read by id answers it.
const parent = reply({ Account: { Id: '12', SyncToken: '0' } });
const missing = reply({ Fault: { Error: [{ code: '610' }] } }, 400);
const bodies = (sent: readonly HttpRequest[]) =>
  sent.map(({ body }) => body?.kind === 'json' && body.value);

describe('writes of QuickBooks Online accounts', () => {
  it('creates an account with every field it can write', async () => {
    const { http, sent: all } = mockHttp([parent, saved]);
    const result = await create(http, {
      name: 'Flour',
      code: '1300',
      description: 'Stock on hand',
      type: 'inventory',
      parentId: RemoteId.parse('12'),
    });
    const sent = all.slice(1);
    expect(sent.map(({ query }) => query?.['minorversion'])).toEqual(['75']);
    expect(sent.map(({ query: _query, ...rest }) => rest)).toEqual([
      {
        method: 'POST',
        url: `${BASE}/account`,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: {
          kind: 'json',
          value: {
            Name: 'Flour',
            AcctNum: '1300',
            Description: 'Stock on hand',
            ParentRef: { value: '12' },
            AccountType: 'Other Current Asset',
            AccountSubType: 'Inventory',
          },
        },
        operation: 'account.create',
        retrySafe: true,
      },
    ]);
    expect(result.ok && result.value).toEqual(
      expect.objectContaining({ id: '81', version: '2', type: 'inventory' }),
    );
  });

  it('sends a new request id with each write, so a retry is not a second write', async () => {
    const { http, sent } = mockHttp([saved, saved]);
    await create(http, { name: 'Rent', type: 'expense' });
    await create(http, { name: 'Rent', type: 'expense' });
    const ids = sent.map(({ query }) => query?.['requestid'] ?? '');
    expect(ids[0]).toMatch(/^[\da-f-]{36}$/u);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it.each([
    [
      'current_asset',
      {
        AccountType: 'Other Current Asset',
        AccountSubType: 'OtherCurrentAssets',
      },
    ],
    ['expense', { AccountType: 'Expense' }],
    [
      'fixed_asset',
      { AccountType: 'Fixed Asset', AccountSubType: 'OtherFixedAssets' },
    ],
    ['equity', { AccountType: 'Equity', AccountSubType: 'OwnersEquity' }],
    ['non_current_liability', { AccountType: 'Long Term Liability' }],
  ] as const)('creates the type %s', async (type, sentType) => {
    const { http, sent } = mockHttp([saved]);
    await create(http, { name: 'Rent', type });
    expect(bodies(sent)).toEqual([{ Name: 'Rent', ...sentType }]);
  });

  // Sandbox, 2026-12-19: the answer to a create has CreateTime and no LastUpdatedTime.
  it('reads a just created account as last changed when it was made', async () => {
    const { MetaData, ...rest } = BARE;
    const record = { ...rest, MetaData: { CreateTime: MetaData.CreateTime } };
    const { http } = mockHttp([reply({ Account: record, time: 'x' })]);
    const result = await create(http, { name: 'Rent', type: 'expense' });
    expect(result.ok && result.value.updatedAt).toBe(
      '2026-11-13T18:25:02.000Z',
    );
  });

  it('refuses a saved account that has no unified equivalent', async () => {
    const record = { ...RECORD, AccountType: 'Non-Posting' };
    const { http } = mockHttp([reply({ Account: record, time: 'x' })]);
    const result = await create(http, { name: 'Flour', type: 'expense' });
    expect(result.ok || result.error.code).toBe('response_invalid');
  });

  it('changes only the fields given, at the version given', async () => {
    const { http, sent: all } = mockHttp([parent, saved]);
    const result = await update(
      http,
      {
        name: 'Rye',
        code: '1310',
        description: 'Grain',
        parentId: RemoteId.parse('14'),
      },
      { expectedVersion: '2' },
    );
    const sent = all.slice(1);
    expect(
      sent.map(({ method, url, operation, retrySafe }) => ({
        method,
        url,
        operation,
        retrySafe,
      })),
    ).toEqual([
      {
        method: 'POST',
        url: `${BASE}/account`,
        operation: 'account.update',
        retrySafe: true,
      },
    ]);
    expect(bodies(sent)).toEqual([
      {
        Id: '81',
        SyncToken: '2',
        sparse: true,
        Name: 'Rye',
        AcctNum: '1310',
        Description: 'Grain',
        ParentRef: { value: '14' },
      },
    ]);
    expect(result.ok && result.value.id).toBe('81');
  });

  it.each([
    ['archived', false],
    ['active', true],
  ] as const)('sends a status of %s as Active %s', async (status, active) => {
    const { http, sent } = mockHttp([saved]);
    await update(http, { status }, { expectedVersion: '2' });
    expect(bodies(sent)).toEqual([
      { Id: '81', SyncToken: '2', sparse: true, Active: active },
    ]);
  });

  it('archives after the other changes, because QuickBooks drops what comes with it', async () => {
    const { http, sent } = mockHttp([saved, saved, saved]);
    const changes = { status: 'archived', name: 'Rye' } as const;
    await update(http, changes, { expectedVersion: '1' });
    const written = { Id: '81', sparse: true };
    expect(bodies(sent)).toEqual([
      { ...written, SyncToken: '1', Name: 'Rye' },
      false,
      { ...written, SyncToken: '2', Active: false },
    ]);
  });

  it('does not archive when the other changes are refused', async () => {
    const stale = { Fault: { Error: [{ code: '5010' }] } };
    const { http, sent } = mockHttp([reply(stale, 400)]);
    const changes = { status: 'archived', name: 'Rye' } as const;
    const result = await update(http, changes, { expectedVersion: '1' });
    expect([result.ok || result.error.code, sent.length]).toEqual([
      'conflict',
      1,
    ]);
  });

  it('reads the latest version first when none is given', async () => {
    const { http, sent } = mockHttp([saved, saved]);
    await update(http, { name: 'Rye' });
    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${BASE}/account/81`,
      `POST ${BASE}/account`,
    ]);
    expect(bodies(sent)[1]).toEqual({
      Id: '81',
      SyncToken: '2',
      sparse: true,
      Name: 'Rye',
    });
  });

  it('hands on a failed read before an update, and sends nothing more', async () => {
    const fault = { Fault: { Error: [{ code: '610' }] } };
    const { http, sent } = mockHttp([reply(fault, 400)]);
    const result = await update(http, { name: 'Rye' });
    expect([result.ok || result.error.code, sent.length]).toEqual([
      'not_found',
      1,
    ]);
  });

  // Sandbox, 2026-12-20: a parent that is not there is fault 2010, which names no field, so the
  // parent is read first.
  it.each([
    [
      'create',
      async (http: HttpClient) =>
        await create(http, {
          name: 'Rye',
          type: 'expense',
          parentId: RemoteId.parse('12'),
        }),
    ],
    [
      'update',
      async (http: HttpClient) =>
        await update(
          http,
          { parentId: RemoteId.parse('12') },
          { expectedVersion: '2' },
        ),
    ],
  ])(
    'refuses a %s whose parent is not there, and writes nothing',
    async (_name, write) => {
      const { http, sent } = mockHttp([missing]);
      const result = await write(http);
      expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
        `GET ${BASE}/account/12`,
      ]);
      expect(result.ok || result.error).toMatchObject({
        code: 'rejected',
        reason: 'other',
        issues: [{ path: 'parentId', message: 'No account has this id.' }],
      });
    },
  );

  it('hands on a failed read of the parent', async () => {
    const { http, sent } = mockHttp([reply({}, 500)]);
    const result = await create(http, {
      name: 'Rye',
      type: 'expense',
      parentId: RemoteId.parse('12'),
    });
    expect([result.ok || result.error.code, sent.length]).toEqual([
      'unavailable',
      1,
    ]);
  });

  it('hands on a refused write', async () => {
    const stale = { Fault: { Error: [{ code: '5010' }] } };
    const { http } = mockHttp([reply(stale, 400)]);
    const result = await update(
      http,
      { name: 'Rye' },
      { expectedVersion: '1' },
    );
    expect(result.ok || result.error.code).toBe('conflict');
  });
});

describe('the field a refused account write names', () => {
  it.each([
    ['Name', 'name'],
    ['AcctNum', 'code'],
    ['Description', 'description'],
    ['ParentRef.value', 'parentId'],
  ])('reads element %s as %s', async (element, path) => {
    const refused = { Fault: { Error: [{ code: '6000', element }] } };
    const { http } = mockHttp([reply(refused, 400), reply(refused, 400)]);
    const results = [
      await create(http, { name: 'Flour', type: 'inventory' }),
      await update(http, { name: 'Rye' }, { expectedVersion: '1' }),
    ];
    expect(
      results.map(one => one.ok || one.error.issues?.map(i => i.path)),
    ).toEqual([[path], [path]]);
  });
});
