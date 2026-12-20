import type { ListQuery } from 'billfold';
import type { HttpClient, JsonValue } from 'billfold/connector';
import { RemoteId } from 'billfold';
import { encodeCursor } from 'billfold/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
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

  it('refuses an account whose type has no unified type', async () => {
    const record = {
      ...BARE,
      AccountType: 'Non-Posting',
      AccountSubType: 'PurchaseOrderAccount',
    };
    const listed = await listOf({}, found(record));
    const { http } = mockHttp([reply({ Account: record, time: 'x' })]);
    const read = await get(http, '7');
    expect([listed.result, read].map(one => one.ok || one.error.code)).toEqual([
      'response_invalid',
      'response_invalid',
    ]);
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
      "select * from Account where MetaData.LastUpdatedTime >= '2026-11-01T00:00:00.000Z'" +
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
