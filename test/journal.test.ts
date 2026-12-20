import { RemoteId } from 'billfold';
import type { JsonValue } from 'billfold/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const { journal_entry: journals = {} } = adapterOf(SETTINGS).objects;

/** The journal entries of one page, or the error code. */
async function journalsFrom(...records: readonly JsonValue[]) {
  if (journals.list === undefined) {
    throw new Error('The adapter has no list of journal entries.');
  }
  const { http } = mockHttp([
    reply({
      QueryResponse: { JournalEntry: records, startPosition: 1 },
      time: 'x',
    }),
  ]);
  const page = await journals.list(callContext(http), {});
  return page.ok ? page.value.items : page.error.code;
}

const line = (
  id: string,
  posting: string,
  amount: number,
  more: object = {},
) => ({
  Id: id,
  Description: `Line ${id}`,
  Amount: amount,
  DetailType: 'JournalEntryLineDetail',
  JournalEntryLineDetail: {
    PostingType: posting,
    AccountRef: { value: `8${id}`, name: 'An account' },
    ...more,
  },
  CustomExtensions: [],
});

// The fields as the sandbox returned them on 2026-12-20, with invented names and amounts.
const ENTRY = {
  Id: '9',
  SyncToken: '0',
  DocNumber: 'J-4',
  TxnDate: '2026-11-30',
  CurrencyRef: { value: 'USD', name: 'United States Dollar' },
  PrivateNote: 'Month end',
  Adjustment: false,
  TotalAmt: 0,
  TxnTaxDetail: {},
  Line: [
    line('0', 'Debit', 250.5, {
      ClassRef: { value: '7' },
      DepartmentRef: { value: '2' },
      Entity: { Type: 'Customer', EntityRef: { value: '58' } },
    }),
    line('1', 'Credit', 250.5, {
      Entity: { Type: 'Vendor', EntityRef: { value: '41' } },
    }),
  ],
  domain: 'QBO',
  sparse: false,
  MetaData: {
    CreateTime: '2026-11-13T10:25:02-08:00',
    LastUpdatedTime: '2026-11-14T09:00:00-08:00',
  },
};
const UNIFIED = {
  id: '9',
  version: '0',
  createdAt: '2026-11-13T18:25:02.000Z',
  updatedAt: '2026-11-14T17:00:00.000Z',
  status: 'posted',
  number: 'J-4',
  date: '2026-11-30',
  currency: 'USD',
  memo: 'Month end',
  lines: [
    {
      id: '0',
      accountId: '80',
      side: 'debit',
      amount: 25050,
      description: 'Line 0',
      contactId: 'customer:58',
      tracking: [
        { categoryId: 'class', optionId: 'class:7' },
        { categoryId: 'department', optionId: 'department:2' },
      ],
    },
    {
      id: '1',
      accountId: '81',
      side: 'credit',
      amount: 25050,
      description: 'Line 1',
      contactId: 'vendor:41',
      tracking: [],
    },
  ],
};

describe('the journal entries of QuickBooks v3-75', () => {
  it('lists journal entries, with sides, names and tracking', async () => {
    if (journals.list === undefined) {
      throw new Error('The adapter has no list of journal entries.');
    }
    const { http, sent } = mockHttp([
      reply({ QueryResponse: { JournalEntry: [ENTRY] }, time: 'x' }),
    ]);
    const page = await journals.list(callContext(http), {
      includeArchived: true,
    });
    expect(page.ok && page.value.items).toEqual([UNIFIED]);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from JournalEntry startposition 1 maxresults 1000',
    ]);
  });

  it('reads a journal entry by its id', async () => {
    if (journals.get === undefined) {
      throw new Error('The adapter has no read of a journal entry.');
    }
    const { http, sent } = mockHttp([
      reply({ JournalEntry: ENTRY, time: 'x' }),
    ]);
    const result = await journals.get(callContext(http), RemoteId.parse('9'));
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/journalentry/9`]);
    expect(result.ok && result.value).toEqual(UNIFIED);
  });

  // An employee is not a contact.
  it('reads a line for an employee without a contact', async () => {
    const items = await journalsFrom({
      ...ENTRY,
      Line: [
        line('0', 'Debit', 10, {
          Entity: { Type: 'Employee', EntityRef: { value: '5' } },
        }),
        line('1', 'Credit', 10),
      ],
    });
    expect(items).toMatchObject([
      { lines: [{ id: '0', side: 'debit', amount: 1000 }, { id: '1' }] },
    ]);
    expect(items).not.toMatchObject([{ lines: [{ contactId: '5' }] }]);
  });

  it('reads the tax code of a line as its tax rate', async () => {
    const items = await journalsFrom({
      ...ENTRY,
      Line: [
        line('0', 'Debit', 10, { TaxCodeRef: { value: '4' } }),
        line('1', 'Credit', 10),
      ],
    });
    expect(items).toMatchObject([{ lines: [{ taxRateId: '4' }, { id: '1' }] }]);
    expect(items).not.toMatchObject([{ lines: [{}, { taxRateId: '4' }] }]);
  });

  it('leaves out a description line, which posts nothing', async () => {
    const items = await journalsFrom({
      ...ENTRY,
      Line: [
        ...ENTRY.Line,
        { Id: '2', Description: 'A note', DetailType: 'DescriptionOnly' },
      ],
    });
    expect(items).toEqual([UNIFIED]);
  });

  it('leaves out what an entry without them does not have', async () => {
    const { DocNumber: _number, PrivateNote: _note, ...bare } = ENTRY;
    const items = await journalsFrom(bare);
    expect(items).toMatchObject([{ id: '9' }]);
    expect(items).not.toMatchObject([{ number: 'J-4' }]);
    expect(items).not.toMatchObject([{ memo: 'Month end' }]);
  });

  it('reads an empty note as no memo', async () => {
    const items = await journalsFrom({ ...ENTRY, PrivateNote: '' });
    expect(items).not.toMatchObject([{ memo: '' }]);
    expect(items).toMatchObject([{ number: 'J-4' }]);
  });

  it.each<readonly [string, JsonValue]>([
    ['a side it does not know', { ...ENTRY, Line: [line('0', 'Both', 10)] }],
    [
      'an amount finer than the currency',
      { ...ENTRY, Line: [line('0', 'Debit', 10.001)] },
    ],
    [
      'a line without its detail',
      {
        ...ENTRY,
        Line: [{ Id: '0', Amount: 1, DetailType: 'JournalEntryLineDetail' }],
      },
    ],
  ])('refuses %s', async (_, record) => {
    expect(await journalsFrom(record)).toBe('response_invalid');
  });
});
