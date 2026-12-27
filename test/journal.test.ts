import {
  CurrencyCode,
  JournalEntryCreate,
  JournalEntryUpdate,
  JournalLineWrite,
  RemoteId,
} from '@billfold/server';
import type {
  HttpClient,
  HttpRequest,
  HttpResponse,
  JsonValue,
} from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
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

  // UK sandbox company, 2026-12-23: Amount is without the tax, also for an entry made with it.
  it('reads the tax of a line next to its amount, and none where there is none', async () => {
    const taxed = { TaxCodeRef: { value: '3' }, TaxAmount: 20 };
    const items = await journalsFrom({
      ...ENTRY,
      Line: [
        line('0', 'Debit', 100, taxed),
        line('1', 'Credit', 120, { ...taxed, TaxAmount: 0 }),
      ],
    });
    expect(items).toMatchObject([
      { lines: [{ amount: 10000, taxAmount: 2000 }, { amount: 12000 }] },
    ]);
    expect(items).not.toHaveProperty('0.lines.1.taxAmount');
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
      'a tax finer than the currency',
      { ...ENTRY, Line: [line('0', 'Debit', 10, { TaxAmount: 2.001 })] },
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

const NEW: JournalEntryCreate = JournalEntryCreate.parse({
  number: 'J-4',
  date: '2026-11-30',
  currency: 'USD',
  exchangeRate: '1',
  memo: 'Month end',
  post: true,
  lines: [
    {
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
      accountId: '81',
      side: 'credit',
      amount: 25050,
      contactId: 'vendor:41',
      tracking: [],
    },
  ],
});

const detail = (posting: string, account: string, more: object = {}) => ({
  DetailType: 'JournalEntryLineDetail',
  JournalEntryLineDetail: {
    PostingType: posting,
    AccountRef: { value: account },
    ...more,
  },
});

const create = async (http: HttpClient, input: JournalEntryCreate) => {
  if (journals.create === undefined) {
    throw new Error('The adapter has no create of a journal entry.');
  }
  return await journals.create(callContext(http), input);
};

const bodies = (sent: readonly HttpRequest[]) =>
  sent.map(({ body }) => body?.kind === 'json' && body.value);

/** Changes an entry that is read first, and gives what was sent after that read. */
const changeFrom = async (current: HttpResponse, changes: object) => {
  if (journals.update === undefined) {
    throw new Error('The adapter has no update of a journal entry.');
  }
  const { http, sent } = mockHttp([current, reply({ JournalEntry: ENTRY })]);
  const input = JournalEntryUpdate.parse(changes);
  const id = RemoteId.parse('9');
  const result = await journals.update(callContext(http), id, input, {});
  return { code: result.ok || result.error.code, sent: bodies(sent).slice(1) };
};

const remove = async (http: HttpClient, id: string) => {
  if (journals.delete === undefined) {
    throw new Error('The adapter has no delete of a journal entry.');
  }
  return await journals.delete(callContext(http), RemoteId.parse(id), {});
};

// The form of a Fault as the sandbox returned it on 2026-12-20, with the text shortened.
const GONE = JSON.stringify({
  Fault: {
    Error: [{ Message: 'Message', Detail: 'Detail', code: '610' }],
    type: 'ValidationFault',
  },
});

describe('writes of QuickBooks journal entries', () => {
  it('creates an entry with every field it can write', async () => {
    const { http, sent } = mockHttp([
      reply({ JournalEntry: ENTRY, time: 'x' }),
    ]);
    const result = await create(http, NEW);
    expect(sent.map(({ url, operation }) => ({ url, operation }))).toEqual([
      { url: `${BASE}/journalentry`, operation: 'journalentry.create' },
    ]);
    expect(bodies(sent)).toEqual([
      {
        DocNumber: 'J-4',
        TxnDate: '2026-11-30',
        CurrencyRef: { value: 'USD' },
        ExchangeRate: 1,
        PrivateNote: 'Month end',
        Line: [
          {
            Amount: 250.5,
            Description: 'Line 0',
            ...detail('Debit', '80', {
              Entity: { Type: 'Customer', EntityRef: { value: '58' } },
              ClassRef: { value: '7' },
              DepartmentRef: { value: '2' },
            }),
          },
          {
            Amount: 250.5,
            ...detail('Credit', '81', {
              Entity: { Type: 'Vendor', EntityRef: { value: '41' } },
            }),
          },
        ],
      },
    ]);
    expect(result.ok && result.value).toEqual(UNIFIED);
  });

  it('sends only what an entry has', async () => {
    const { http, sent } = mockHttp([
      reply({ JournalEntry: ENTRY, time: 'x' }),
    ]);
    const { number: _n, exchangeRate: _r, memo: _m, ...bare } = NEW;
    await create(http, {
      ...bare,
      lines: NEW.lines.map(({ accountId, side, amount }) => ({
        accountId,
        side,
        amount,
        tracking: [],
      })),
    });
    expect(bodies(sent)).toEqual([
      {
        TxnDate: '2026-11-30',
        CurrencyRef: { value: 'USD' },
        Line: [
          { Amount: 250.5, ...detail('Debit', '80') },
          { Amount: 250.5, ...detail('Credit', '81') },
        ],
      },
    ]);
  });

  it.each([
    ['a contact id it did not make', { contactId: 'employee:5' }, 'contactId'],
    [
      'an option of another category',
      { tracking: [{ categoryId: 'class', optionId: 'department:2' }] },
      'tracking.0.optionId',
    ],
    [
      'a second option of one category',
      {
        tracking: [
          { categoryId: 'class', optionId: 'class:7' },
          { categoryId: 'class', optionId: 'class:8' },
        ],
      },
      'tracking.1.categoryId',
    ],
  ])('refuses %s, and sends nothing', async (_, change, path) => {
    const { http, sent } = mockHttp([]);
    const [first, ...rest] = NEW.lines;
    const result = await create(http, {
      ...NEW,
      lines: [{ ...first, ...change }, ...rest].map(one =>
        JournalLineWrite.parse(one),
      ),
    });
    expect(sent).toEqual([]);
    expect(result.ok || result.error.code).toBe('validation_failed');
    expect(result.ok || result.error.issues?.map(issue => issue.path)).toEqual([
      `lines.0.${path}`,
    ]);
  });

  it('refuses a saved entry that does not fit the unified model', async () => {
    const { http } = mockHttp([
      reply({ JournalEntry: { ...ENTRY, Line: [line('0', 'Both', 1)] } }),
    ]);
    const result = await create(http, NEW);
    expect(result.ok || result.error.code).toBe('response_invalid');
  });

  // Sandbox, 2026-12-20: the delete is a POST with Id and SyncToken; a deleted or missing entry
  // gives fault 610 to a read and to a delete.
  it('deletes an entry at its latest version', async () => {
    const { http, sent } = mockHttp([
      reply({ JournalEntry: { ...ENTRY, SyncToken: '3' }, time: 'x' }),
      reply({
        JournalEntry: { Id: '9', status: 'Deleted', domain: 'QBO' },
        time: 'x',
      }),
    ]);
    const result = await remove(http, '9');
    expect(
      sent.map(({ method, url, query, operation }) => ({
        method,
        url,
        operation: query?.['operation'] ?? operation,
      })),
    ).toEqual([
      {
        method: 'GET',
        url: `${BASE}/journalentry/9`,
        operation: 'journalentry.delete',
      },
      { method: 'POST', url: `${BASE}/journalentry`, operation: 'delete' },
    ]);
    expect(bodies(sent)[1]).toEqual({ Id: '9', SyncToken: '3' });
    expect(result).toEqual({ ok: true, value: undefined });
  });

  it('gives not found for an entry that is gone, and sends no delete', async () => {
    const { http, sent } = mockHttp([reply(GONE, 400)]);
    const result = await remove(http, '9');
    expect(result.ok || result.error.code).toBe('not_found');
    expect(sent).toHaveLength(1);
  });

  it('gives not found for an entry deleted between the read and the delete', async () => {
    const { http } = mockHttp([
      reply({ JournalEntry: ENTRY, time: 'x' }),
      reply(GONE, 400),
    ]);
    const result = await remove(http, '9');
    expect(result.ok || result.error.code).toBe('not_found');
  });
});

/** An entry whose lines have this tax code. */
const taxedWith = (value: string) =>
  reply({
    JournalEntry: {
      ...ENTRY,
      Line: ['Debit', 'Credit'].map((posting, index) =>
        line(String(index), posting, 1, { TaxCodeRef: { value } }),
      ),
    },
  });

// Sandbox, 2026-12-26: a sparse update keeps what it does not name, and new lines replace all lines.
describe('changes of QuickBooks journal entries', () => {
  const lines = NEW.lines.map(one => ({ ...one, amount: 100 }));

  it('sends only the fields that are given', async () => {
    const found = await changeFrom(reply({ JournalEntry: ENTRY }), {
      memo: '',
    });
    const body = { Id: '9', SyncToken: '0', sparse: true, PrivateNote: '' };
    expect(found).toEqual({ code: true, sent: [body] });
  });

  it('replaces the lines, in the currency of the entry', async () => {
    const found = await changeFrom(taxedWith('NON'), { lines });
    expect(found.sent).toMatchObject([
      {
        TxnDate: '2026-11-30',
        CurrencyRef: { value: 'USD' },
        Line: [{ Amount: 1 }, { Amount: 1 }],
      },
    ]);
  });

  it('keeps the lines of an entry with tax, which new lines would remove', async () => {
    const found = await changeFrom(taxedWith('5'), { lines });
    expect(found).toEqual({ code: 'rejected', sent: [] });
  });

  it('hands on a failed read, and sends nothing more', async () => {
    const found = await changeFrom(reply(GONE, 400), { memo: 'A' });
    expect(found).toEqual({ code: 'not_found', sent: [] });
  });
});

it('refuses a currency that has no amounts, and sends nothing', async () => {
  const { http, sent } = mockHttp([]);
  const result = await create(http, {
    ...NEW,
    currency: CurrencyCode.parse('ZZZ'),
  });
  expect(sent).toEqual([]);
  expect(result.ok || result.error.code).toBe('validation_failed');
});
