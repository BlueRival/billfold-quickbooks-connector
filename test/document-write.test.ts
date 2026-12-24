import {
  BillCreate,
  CurrencyCode,
  CreditNoteCreate,
  InvoiceCreate,
  RemoteId,
  VendorCreditCreate,
} from '@billfold/server';
import type {
  HttpClient,
  HttpRequest,
  JsonValue,
} from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { SALE as SALE_DEAL } from '../../../connectors/quickbooks/src/v3-75/map/document-body';
import { checkReferences } from '../../../connectors/quickbooks/src/v3-75/references';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const {
  invoice: invoices = {},
  credit_note: creditNotes = {},
  bill: bills = {},
  vendor_credit: vendorCredits = {},
} = adapterOf(SETTINGS).objects;

// The write, after the reads of the records the document names.
const writes = (sent: readonly HttpRequest[]) =>
  sent.filter(({ method }) => method === 'POST');
const bodies = (sent: readonly HttpRequest[]) =>
  writes(sent).map(({ body }) => body?.kind === 'json' && body.value);
// The records SALE and PURCHASE name, as a read by id answers them.
const exists = (record: string, id: string) =>
  reply({ [record]: { Id: id, SyncToken: '0' } });
const SALE_READS = [exists('Customer', '58'), exists('Item', '4')];
const PURCHASE_READS = [
  exists('Vendor', '41'),
  exists('Account', '56'),
  exists('Item', '11'),
];

const META = {
  CreateTime: '2026-11-13T10:25:02-08:00',
  LastUpdatedTime: '2026-11-14T09:00:00-08:00',
};
// A saved document as the sandbox returned one on 2026-12-20, with invented names and amounts.
const SAVED_SALE = {
  Id: '130',
  SyncToken: '0',
  DocNumber: 'INV-7',
  TxnDate: '2026-11-13',
  DueDate: '2026-12-13',
  CurrencyRef: { value: 'USD' },
  CustomerRef: { value: '58' },
  PrivateNote: 'Thanks',
  Line: [
    {
      Id: '1',
      Description: 'Weekly mowing',
      Amount: 100,
      DetailType: 'SalesItemLineDetail',
      SalesItemLineDetail: {
        ItemRef: { value: '4' },
        UnitPrice: 25,
        Qty: 4,
        TaxCodeRef: { value: 'NON' },
      },
    },
  ],
  TxnTaxDetail: { TotalTax: 0 },
  TotalAmt: 100,
  Balance: 100,
  MetaData: META,
};
const SAVED_PURCHASE = {
  Id: '25',
  SyncToken: '0',
  TxnDate: '2026-11-20',
  CurrencyRef: { value: 'USD' },
  VendorRef: { value: '41' },
  Line: [
    {
      Id: '1',
      Amount: 45.5,
      DetailType: 'AccountBasedExpenseLineDetail',
      AccountBasedExpenseLineDetail: { AccountRef: { value: '56' } },
    },
  ],
  TotalAmt: 45.5,
  Balance: 45.5,
  MetaData: META,
};

const SALE = InvoiceCreate.parse({
  post: true,
  number: 'INV-7',
  contactId: 'customer:58',
  issueDate: '2026-11-13',
  dueDate: '2026-12-13',
  currency: 'USD',
  exchangeRate: '1.5',
  taxMode: 'none',
  memo: 'Thanks',
  lines: [
    {
      description: 'Weekly mowing',
      itemId: '4',
      quantity: '4',
      unitPrice: '25',
      amount: 10000,
      tracking: [],
    },
  ],
});
const PURCHASE = BillCreate.parse({
  post: true,
  contactId: 'vendor:41',
  issueDate: '2026-11-20',
  currency: 'USD',
  taxMode: 'none',
  lines: [
    { description: 'Fuel', accountId: '56', amount: 4550, tracking: [] },
    {
      itemId: '11',
      quantity: '4',
      unitPrice: '7.5',
      amount: 3000,
      tracking: [],
    },
  ],
});

const createInvoice = async (http: HttpClient, input: InvoiceCreate) => {
  if (invoices.create === undefined) {
    throw new Error('The adapter has no create of an invoice.');
  }
  return await invoices.create(callContext(http), input);
};

const createBill = async (http: HttpClient, input: BillCreate) => {
  if (bills.create === undefined) {
    throw new Error('The adapter has no create of a bill.');
  }
  return await bills.create(callContext(http), input);
};

describe('creates of QuickBooks invoices', () => {
  it('creates an invoice with every field it can write', async () => {
    const { http, sent } = mockHttp([
      ...SALE_READS,
      reply({ Invoice: SAVED_SALE }),
    ]);
    const result = await createInvoice(http, SALE);
    expect(
      writes(sent).map(({ url, operation }) => ({ url, operation })),
    ).toEqual([{ url: `${BASE}/invoice`, operation: 'invoice.create' }]);
    expect(bodies(sent)).toEqual([
      {
        CustomerRef: { value: '58' },
        DocNumber: 'INV-7',
        TxnDate: '2026-11-13',
        DueDate: '2026-12-13',
        CurrencyRef: { value: 'USD' },
        ExchangeRate: 1.5,
        PrivateNote: 'Thanks',
        Line: [
          {
            Amount: 100,
            Description: 'Weekly mowing',
            DetailType: 'SalesItemLineDetail',
            SalesItemLineDetail: {
              ItemRef: { value: '4' },
              Qty: 4,
              UnitPrice: 25,
            },
          },
        ],
      },
    ]);
    expect(result.ok && result.value).toMatchObject({
      id: '130',
      contactId: 'customer:58',
      taxMode: 'none',
      total: 10000,
    });
  });

  it('sends only what an invoice has', async () => {
    const { http, sent } = mockHttp([
      ...SALE_READS,
      reply({ Invoice: SAVED_SALE }),
    ]);
    const {
      number: _n,
      dueDate: _d,
      exchangeRate: _r,
      memo: _m,
      ...bare
    } = SALE;
    await createInvoice(http, {
      ...bare,
      lines: [{ itemId: RemoteId.parse('4'), amount: 10000, tracking: [] }],
    });
    expect(bodies(sent)).toEqual([
      {
        CustomerRef: { value: '58' },
        TxnDate: '2026-11-13',
        CurrencyRef: { value: 'USD' },
        Line: [
          {
            Amount: 100,
            DetailType: 'SalesItemLineDetail',
            SalesItemLineDetail: { ItemRef: { value: '4' } },
          },
        ],
      },
    ]);
  });

  it.each(['vendor:41', 'customer', '58'])(
    'refuses the contact %s, and sends nothing',
    async contactId => {
      const { http, sent } = mockHttp([]);
      const result = await createInvoice(http, {
        ...SALE,
        contactId: RemoteId.parse(contactId),
      });
      expect(sent).toEqual([]);
      expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual(
        ['contactId'],
      );
    },
  );

  it.each([
    ['no item', { accountId: '79', amount: 100, tracking: [] }],
    ['an account', { itemId: '4', accountId: '79', amount: 100, tracking: [] }],
  ])('refuses a line with %s, and sends nothing', async (_, line) => {
    const { http, sent } = mockHttp([]);
    const result = await createInvoice(
      http,
      InvoiceCreate.parse({ ...SALE, lines: [line] }),
    );
    expect(sent).toEqual([]);
    expect(result.ok || result.error.issues).toEqual([
      {
        path: 'lines.0',
        message: 'A line of this document names an item and no account.',
      },
    ]);
  });

  it('refuses an amount the currency cannot show, and sends nothing', async () => {
    const { http, sent } = mockHttp([]);
    const result = await createInvoice(http, {
      ...SALE,
      currency: CurrencyCode.parse('ZZZ'),
    });
    expect(sent).toEqual([]);
    expect(result.ok || result.error.code).toBe('validation_failed');
  });

  it('refuses a saved invoice that does not fit the unified model', async () => {
    const { http } = mockHttp([
      reply({ Invoice: { ...SAVED_SALE, CurrencyRef: { value: 'usd' } } }),
    ]);
    const result = await createInvoice(http, SALE);
    expect(result.ok || result.error.code).toBe('response_invalid');
  });

  // Sandbox, 2026-12-20: DocNumber holds 21 characters and PrivateNote 4000; one more is fault
  // 2050 on that element, for each of the four documents.
  it('names the field of a refusal by its unified path', async () => {
    const refused = {
      Fault: { Error: [{ code: '2050', element: 'DueDate' }] },
    };
    const { http } = mockHttp([...SALE_READS, reply(refused, 400)]);
    const result = await createInvoice(http, SALE);
    expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual([
      'dueDate',
    ]);
  });
});

describe('creates of QuickBooks bills', () => {
  it('sends a line with an account and a line with an item', async () => {
    const { http, sent } = mockHttp([
      ...PURCHASE_READS,
      reply({ Bill: SAVED_PURCHASE }),
    ]);
    const result = await createBill(http, PURCHASE);
    expect(writes(sent).map(({ url }) => url)).toEqual([`${BASE}/bill`]);
    expect(bodies(sent)).toEqual([
      {
        VendorRef: { value: '41' },
        TxnDate: '2026-11-20',
        CurrencyRef: { value: 'USD' },
        Line: [
          {
            Amount: 45.5,
            Description: 'Fuel',
            DetailType: 'AccountBasedExpenseLineDetail',
            AccountBasedExpenseLineDetail: { AccountRef: { value: '56' } },
          },
          {
            Amount: 30,
            DetailType: 'ItemBasedExpenseLineDetail',
            ItemBasedExpenseLineDetail: {
              ItemRef: { value: '11' },
              Qty: 4,
              UnitPrice: 7.5,
            },
          },
        ],
      },
    ]);
    expect(result.ok && result.value).toMatchObject({
      id: '25',
      contactId: 'vendor:41',
    });
  });

  it.each([['neither an item nor an account', { amount: 100, tracking: [] }]])(
    'refuses a line with %s, and sends nothing',
    async (_, line) => {
      const { http, sent } = mockHttp([]);
      const result = await createBill(
        http,
        BillCreate.parse({ ...PURCHASE, lines: [PURCHASE.lines[1], line] }),
      );
      expect(sent).toEqual([]);
      expect(result.ok || result.error.code).toBe('validation_failed');
      expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual(
        ['lines.1'],
      );
    },
  );

  it('refuses a customer, and sends nothing', async () => {
    const { http, sent } = mockHttp([]);
    const result = await createBill(http, {
      ...PURCHASE,
      contactId: RemoteId.parse('customer:58'),
    });
    expect(sent).toEqual([]);
    expect(result.ok || result.error.issues?.map(({ path }) => path)).toEqual([
      'contactId',
    ]);
  });
});

// Each document goes to its own entity, and comes back as its own unified type.
describe.each([
  {
    name: 'credit note',
    entity: 'creditmemo',
    record: 'CreditMemo',
    saved: SAVED_SALE,
    reads: SALE_READS,
    create: async (http: HttpClient) => {
      const { dueDate: _d, ...input } = SALE;
      return await creditNotes.create?.(
        callContext(http),
        CreditNoteCreate.parse(input),
      );
    },
    remove: async (http: HttpClient) =>
      await creditNotes.delete?.(callContext(http), RemoteId.parse('7'), {}),
  },
  {
    name: 'vendor credit',
    entity: 'vendorcredit',
    record: 'VendorCredit',
    saved: SAVED_PURCHASE,
    reads: PURCHASE_READS,
    create: async (http: HttpClient) =>
      await vendorCredits.create?.(
        callContext(http),
        VendorCreditCreate.parse(PURCHASE),
      ),
    remove: async (http: HttpClient) =>
      await vendorCredits.delete?.(callContext(http), RemoteId.parse('7'), {}),
  },
  {
    name: 'invoice',
    entity: 'invoice',
    record: 'Invoice',
    saved: SAVED_SALE,
    reads: SALE_READS,
    create: async (http: HttpClient) => await createInvoice(http, SALE),
    remove: async (http: HttpClient) =>
      await invoices.delete?.(callContext(http), RemoteId.parse('7'), {}),
  },
  {
    name: 'bill',
    entity: 'bill',
    record: 'Bill',
    saved: SAVED_PURCHASE,
    reads: PURCHASE_READS,
    create: async (http: HttpClient) => await createBill(http, PURCHASE),
    remove: async (http: HttpClient) =>
      await bills.delete?.(callContext(http), RemoteId.parse('7'), {}),
  },
])(
  'writes of a QuickBooks $name',
  ({ entity, record, saved, reads, create, remove }) => {
    it('creates it at its own entity', async () => {
      const { http, sent } = mockHttp([...reads, reply({ [record]: saved })]);
      const result = await create(http);
      expect(writes(sent).map(({ url }) => url)).toEqual([`${BASE}/${entity}`]);
      expect(result?.ok === true && result.value.id).toBe(saved.Id);
    });

    // Sandbox, 2026-12-20: the delete is a POST with Id and SyncToken, as for a journal entry.
    it('deletes it at its latest version', async () => {
      const latest: JsonValue = { ...saved, Id: '7', SyncToken: '3' };
      const { http, sent } = mockHttp([
        reply({ [record]: latest }),
        reply({ [record]: { Id: '7', status: 'Deleted' } }),
      ]);
      const result = await remove(http);
      expect(
        sent.map(({ method, url, query }) => ({
          method,
          url,
          operation: query?.['operation'],
        })),
      ).toEqual([
        { method: 'GET', url: `${BASE}/${entity}/7`, operation: undefined },
        { method: 'POST', url: `${BASE}/${entity}`, operation: 'delete' },
      ]);
      expect(bodies(sent)).toEqual([{ Id: '7', SyncToken: '3' }]);
      expect(result).toEqual({ ok: true, value: undefined });
    });
  },
);

// Sandbox, 2026-12-20: a document that names a record that is not there is fault 2500, which names
// the field only now and then, so each record is read first; a read of one not there is fault 610.
describe('records a QuickBooks document names', () => {
  const missing = reply({ Fault: { Error: [{ code: '610' }] } }, 400);

  it.each([
    ['contactId', [missing], 'No contact has this id.'],
    [
      'lines.0.accountId',
      [exists('Vendor', '41'), missing],
      'No account has this id.',
    ],
    [
      'lines.1.itemId',
      [exists('Vendor', '41'), exists('Account', '56'), missing],
      'No item has this id.',
    ],
  ])(
    'refuses a bill whose %s is not there, and writes nothing',
    async (path, answers, message) => {
      const { http, sent } = mockHttp(answers);
      const result = await createBill(http, PURCHASE);
      expect(sent.map(({ method }) => method)).not.toContain('POST');
      expect(result.ok || result.error).toMatchObject({
        code: 'rejected',
        reason: 'other',
        issues: [{ path, message }],
      });
    },
  );

  it('reads the contact, each item and each account once, then writes', async () => {
    const { http, sent } = mockHttp([
      exists('Vendor', '41'),
      exists('Account', '56'),
      exists('Item', '11'),
      reply({ Bill: SAVED_PURCHASE }),
    ]);
    const result = await createBill(
      http,
      BillCreate.parse({
        ...PURCHASE,
        lines: [...PURCHASE.lines, ...PURCHASE.lines],
      }),
    );
    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${BASE}/vendor/41`,
      `GET ${BASE}/account/56`,
      `GET ${BASE}/item/11`,
      `POST ${BASE}/bill`,
    ]);
    expect(result.ok).toBe(true);
  });

  it('reads a customer for an invoice', async () => {
    const { http, sent } = mockHttp([missing]);
    await createInvoice(http, SALE);
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/customer/58`]);
  });

  it('leaves a contact of another role to the body, which refuses it', async () => {
    const { http, sent } = mockHttp([exists('Item', '4')]);
    const result = await checkReferences(
      callContext(http),
      [SETTINGS, SALE_DEAL],
      {
        ...SALE,
        contactId: RemoteId.parse('vendor:41'),
      },
    );
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/item/4`]);
    expect(result.ok).toBe(true);
  });

  it('hands on a failed read', async () => {
    const { http, sent } = mockHttp([reply({}, 403)]);
    const result = await createBill(http, PURCHASE);
    expect(sent).toHaveLength(1);
    expect(result.ok || result.error.code).not.toBe('rejected');
  });
});
