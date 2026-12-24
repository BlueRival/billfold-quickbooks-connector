import { RemoteId } from '@billfold/server';
import type { ListQuery } from '@billfold/server';
import type { HttpClient, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const items = adapterOf(SETTINGS).objects.item ?? {};

const list = async (http: HttpClient, query: ListQuery) => {
  if (items.list === undefined) {
    throw new Error('The adapter has no list of items.');
  }
  return await items.list(callContext(http), query);
};

const get = async (http: HttpClient, id: string) => {
  if (items.get === undefined) {
    throw new Error('The adapter has no read of an item.');
  }
  return await items.get(callContext(http), RemoteId.parse(id));
};

const META = {
  CreateTime: '2026-11-13T10:25:02-08:00',
  LastUpdatedTime: '2026-11-14T09:00:00-08:00',
};
// The fields as the sandbox returned them on 2026-12-20, with invented names and amounts.
const INVENTORY = {
  Id: '11',
  SyncToken: '2',
  Name: 'Garden Hose',
  FullyQualifiedName: 'Garden Hose',
  Sku: 'GH-50',
  Description: 'Fifty feet of hose',
  PurchaseDesc: 'Hose, bulk',
  Active: true,
  Type: 'Inventory',
  Taxable: true,
  UnitPrice: 24.5,
  PurchaseCost: 12.75,
  TrackQtyOnHand: true,
  QtyOnHand: 40,
  InvStartDate: '2026-01-01',
  IncomeAccountRef: { value: '79', name: 'Sales' },
  ExpenseAccountRef: { value: '80', name: 'Cost of Goods Sold' },
  AssetAccountRef: { value: '81', name: 'Inventory Asset' },
  domain: 'QBO',
  sparse: false,
  MetaData: META,
};
const SERVICE = {
  Id: '4',
  SyncToken: '0',
  Name: 'Lawn Care',
  FullyQualifiedName: 'Lawn Care',
  Active: false,
  Type: 'Service',
  Taxable: false,
  UnitPrice: 0,
  PurchaseCost: 0,
  TrackQtyOnHand: false,
  IncomeAccountRef: { value: '45', name: 'Services' },
  domain: 'QBO',
  sparse: false,
  MetaData: META,
};
const found = (...records: readonly JsonValue[]): JsonValue => ({
  QueryResponse: {
    Item: records,
    startPosition: 1,
    maxResults: records.length,
  },
  time: 'x',
});

describe('the items of QuickBooks v3-75', () => {
  it('maps every field of an inventory item and of a bare service', async () => {
    const { http } = mockHttp([reply(found(INVENTORY, SERVICE))]);
    const result = await list(http, {});
    expect(result.ok && result.value.items).toEqual([
      {
        id: '11',
        version: '2',
        createdAt: '2026-11-13T18:25:02.000Z',
        updatedAt: '2026-11-14T17:00:00.000Z',
        status: 'active',
        name: 'Garden Hose',
        code: 'GH-50',
        description: 'Fifty feet of hose',
        type: 'inventory',
        sales: { unitPrice: '24.5', accountId: '79' },
        purchase: {
          unitPrice: '12.75',
          accountId: '80',
          description: 'Hose, bulk',
        },
        quantityOnHand: '40',
      },
      {
        id: '4',
        version: '0',
        createdAt: '2026-11-13T18:25:02.000Z',
        updatedAt: '2026-11-14T17:00:00.000Z',
        status: 'archived',
        name: 'Lawn Care',
        type: 'service',
        sales: { unitPrice: '0', accountId: '45', taxRateId: 'NON' },
      },
    ]);
  });

  // UK and Canadian sandbox companies, 2026-12-23: Taxable is false on every item there.
  it('gives an item outside the US the tax rates it names, and no other', async () => {
    const abroad = {
      ...SERVICE,
      SalesTaxIncluded: false,
      ExpenseAccountRef: { value: '80' },
    };
    const coded = {
      ...abroad,
      SalesTaxCodeRef: { value: '3' },
      PurchaseTaxCodeRef: { value: '5' },
    };
    const { http } = mockHttp([reply(found(abroad, coded))]);
    const result = await list(http, {});
    expect(result.ok && result.value.items).toMatchObject([
      { sales: { accountId: '45' } },
      { sales: { taxRateId: '3' }, purchase: { taxRateId: '5' } },
    ]);
    expect(result).not.toHaveProperty('value.items.0.sales.taxRateId');
  });

  it('maps a non-inventory item', async () => {
    const record = { ...SERVICE, Type: 'NonInventory' };
    const { http } = mockHttp([reply({ Item: record, time: 'x' })]);
    const result = await get(http, '4');
    expect(result.ok && result.value.type).toBe('non_inventory');
  });

  it.each(['Category', 'Group', 'Bundle', 'Other Charge', 'Discount'])(
    'leaves out an item of the type %s, which has no unified equivalent',
    async type => {
      const record = { ...SERVICE, Type: type };
      const { http } = mockHttp([
        reply(found(record)),
        reply({ Item: record, time: 'x' }),
      ]);
      const listed = await list(http, {});
      const read = await get(http, '4');
      expect([listed, read].map(one => one.ok || one.error.code)).toEqual([
        true,
        'not_found',
      ]);
      expect(listed.ok && listed.value.items).toEqual([]);
    },
  );

  // Sandbox, 2026-12-20: a bill line with an item that has a cost and no expense account is fault
  // 6000, so such an item is not bought.
  it('reads no purchase side on an item with no expense account', async () => {
    const { http } = mockHttp([reply({ Item: SERVICE, time: 'x' })]);
    const result = await get(http, '4');
    expect(result.ok && result.value).not.toHaveProperty('purchase');
  });

  it('leaves out a side with nothing on it', async () => {
    const bare = new Set(['UnitPrice', 'IncomeAccountRef', 'Taxable']);
    const record = Object.fromEntries(
      Object.entries(SERVICE).filter(([key]) => !bare.has(key)),
    );
    const { http } = mockHttp([reply({ Item: record, time: 'x' })]);
    const result = await get(http, '4');
    expect(result.ok && result.value).not.toHaveProperty('sales');
  });

  it('reads the tax codes an item names, apart from TAX', async () => {
    const coded = {
      ...SERVICE,
      SalesTaxCodeRef: { value: '7' },
      PurchaseTaxCodeRef: { value: '8' },
      ExpenseAccountRef: { value: '80' },
    };
    const deferred = { ...INVENTORY, SalesTaxCodeRef: { value: 'TAX' } };
    const { http } = mockHttp([reply(found(coded, deferred))]);
    const result = await list(http, {});
    expect(
      result.ok &&
        result.value.items.map(item => [
          item.sales?.taxRateId,
          item.purchase?.taxRateId,
        ]),
    ).toEqual([
      ['7', '8'],
      [undefined, undefined],
    ]);
  });

  it('refuses a price that is not a plain decimal', async () => {
    const record = { ...SERVICE, UnitPrice: 1e21 };
    const { http } = mockHttp([reply(found(record))]);
    const result = await list(http, {});
    expect(result.ok || result.error.code).toBe('response_invalid');
  });

  it('queries items, archived ones too when asked', async () => {
    const { http, sent } = mockHttp([reply(found())]);
    await list(http, { includeArchived: true, pageSize: 5 });
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from Item where Active in (true, false) startposition 1 maxresults 5',
    ]);
  });

  it('reads an item by its id', async () => {
    const { http, sent } = mockHttp([reply({ Item: INVENTORY, time: 'x' })]);
    const result = await get(http, '11');
    expect([sent.map(({ url }) => url), result.ok && result.value.id]).toEqual([
      [`${BASE}/item/11`],
      '11',
    ]);
  });

  it('answers not_found for an item QuickBooks does not have', async () => {
    const fault = {
      Fault: { Error: [{ code: '610' }], type: 'ValidationFault' },
    };
    const { http } = mockHttp([reply(fault, 400)]);
    const result = await get(http, '99');
    expect(result.ok || result.error.code).toBe('not_found');
  });
});
