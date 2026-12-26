import { RemoteId } from '@billfold/server';
import type { ListQuery } from '@billfold/server';
import type { HttpClient, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const {
  invoice: invoices = {},
  credit_note: creditNotes = {},
  bill: bills = {},
  vendor_credit: vendorCredits = {},
} = adapterOf(SETTINGS).objects;

const listInvoices = async (http: HttpClient, query: ListQuery = {}) => {
  if (invoices.list === undefined) {
    throw new Error('The adapter has no list of invoices.');
  }
  return await invoices.list(callContext(http), query);
};

const getInvoice = async (http: HttpClient, id: string) => {
  if (invoices.get === undefined) {
    throw new Error('The adapter has no read of an invoice.');
  }
  return await invoices.get(callContext(http), RemoteId.parse(id));
};

const listCreditNotes = async (http: HttpClient) => {
  if (creditNotes.list === undefined) {
    throw new Error('The adapter has no list of credit notes.');
  }
  return await creditNotes.list(callContext(http), {});
};

const getBill = async (http: HttpClient, id: string) => {
  if (bills.get === undefined) {
    throw new Error('The adapter has no read of a bill.');
  }
  return await bills.get(callContext(http), RemoteId.parse(id));
};

const listVendorCredits = async (http: HttpClient) => {
  if (vendorCredits.list === undefined) {
    throw new Error('The adapter has no list of vendor credits.');
  }
  return await vendorCredits.list(callContext(http), {});
};

const listBills = async (http: HttpClient) => {
  if (bills.list === undefined) {
    throw new Error('The adapter has no list of bills.');
  }
  return await bills.list(callContext(http), {});
};

const getCreditNote = async (http: HttpClient, id: string) => {
  if (creditNotes.get === undefined) {
    throw new Error('The adapter has no read of a credit note.');
  }
  return await creditNotes.get(callContext(http), RemoteId.parse(id));
};

const getVendorCredit = async (http: HttpClient, id: string) => {
  if (vendorCredits.get === undefined) {
    throw new Error('The adapter has no read of a vendor credit.');
  }
  return await vendorCredits.get(callContext(http), RemoteId.parse(id));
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

/** The invoices of one page, or the error code. */
async function invoicesFrom(...records: readonly JsonValue[]) {
  const { http } = mockHttp([reply(found('Invoice', ...records))]);
  const page = await listInvoices(http);
  return page.ok ? page.value.items : page.error.code;
}

const META = {
  CreateTime: '2026-11-13T10:25:02-08:00',
  LastUpdatedTime: '2026-11-14T09:00:00-08:00',
};
const RECORD = {
  createdAt: '2026-11-13T18:25:02.000Z',
  updatedAt: '2026-11-14T17:00:00.000Z',
};
const SALES_LINE = {
  Id: '1',
  LineNum: 1,
  Description: 'Weekly mowing',
  Amount: 100,
  DetailType: 'SalesItemLineDetail',
  SalesItemLineDetail: {
    ItemRef: { value: '4', name: 'Lawn Care' },
    ItemAccountRef: { value: '79', name: 'Sales' },
    ClassRef: { value: '7' },
    UnitPrice: 25,
    Qty: 4,
    TaxCodeRef: { value: 'TAX' },
  },
};
/** The sales line, naming another tax code. */
const coded = (value: string) => ({
  ...SALES_LINE,
  SalesItemLineDetail: {
    ...SALES_LINE.SalesItemLineDetail,
    TaxCodeRef: { value },
  },
});
const SUBTOTAL_LINE = {
  Amount: 100,
  DetailType: 'SubTotalLineDetail',
  SubTotalLineDetail: {},
};
const DISCOUNT_LINE = {
  Id: '2',
  Amount: 10,
  DetailType: 'DiscountLineDetail',
  DiscountLineDetail: {
    PercentBased: true,
    DiscountPercent: 10,
    DiscountAccountRef: { value: '86' },
  },
};
const { Amount: _amount, ...DISCOUNT_WITHOUT_AMOUNT } = DISCOUNT_LINE;
// The fields as the sandbox returned them on 2026-12-20, with invented names and amounts.
const INVOICE = {
  Id: '130',
  SyncToken: '3',
  DocNumber: '1037',
  TxnDate: '2026-11-13',
  DueDate: '2026-12-13',
  CurrencyRef: { value: 'USD', name: 'United States Dollar' },
  CustomerRef: { value: '58', name: 'Green Acres' },
  PrivateNote: 'Gate code 1234',
  DepartmentRef: { value: '2' },
  Line: [SALES_LINE, DISCOUNT_LINE, SUBTOTAL_LINE],
  TxnTaxDetail: { TotalTax: 7.2 },
  TotalAmt: 97.2,
  Balance: 40.5,
  ApplyTaxAfterDiscount: false,
  domain: 'QBO',
  sparse: false,
  MetaData: META,
};
const TRACKING = [{ categoryId: 'department', optionId: 'department:2' }];
const UNIFIED = {
  id: '130',
  version: '3',
  ...RECORD,
  status: 'open',
  number: '1037',
  contactId: 'customer:58',
  issueDate: '2026-11-13',
  dueDate: '2026-12-13',
  currency: 'USD',
  taxMode: 'exclusive',
  memo: 'Gate code 1234',
  lines: [
    {
      id: '1',
      description: 'Weekly mowing',
      itemId: '4',
      accountId: '79',
      quantity: '4',
      unitPrice: '25',
      amount: 10000,
      tracking: [{ categoryId: 'class', optionId: 'class:7' }, ...TRACKING],
    },
    { id: '2', accountId: '86', amount: -1000, tracking: TRACKING },
  ],
  subtotal: 9000,
  taxTotal: 720,
  total: 9720,
  balance: 4050,
};

describe('the invoices of QuickBooks v3-75', () => {
  it('lists invoices, with lines, totals and tracking, and no Active filter', async () => {
    const { http, sent } = mockHttp([reply(found('Invoice', INVOICE))]);
    const page = await listInvoices(http, { includeArchived: true });
    expect(page.ok && page.value.items).toEqual([UNIFIED]);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from Invoice startposition 1 maxresults 1000',
    ]);
  });

  it('reads a paid invoice as closed', async () => {
    const items = await invoicesFrom({ ...INVOICE, Balance: 0 });
    expect(items).toEqual([{ ...UNIFIED, status: 'closed', balance: 0 }]);
  });

  // A void in the sandbox, 2026-12-20, set every amount to 0 and put "Voided - " before the note.
  it('reads a voided invoice as void, with its own note', async () => {
    const voided = {
      ...INVOICE,
      PrivateNote: 'Voided - Gate code 1234',
      Line: [{ ...SALES_LINE, Amount: 0 }],
      TxnTaxDetail: { TotalTax: 0 },
      TotalAmt: 0,
      Balance: 0,
    };
    const items = await invoicesFrom(voided);
    expect(items).toMatchObject([
      { status: 'void', memo: 'Gate code 1234', total: 0, balance: 0 },
    ]);
  });

  it('reads an invoice of 0 with an ordinary note as closed, not void', async () => {
    const items = await invoicesFrom({ ...INVOICE, TotalAmt: 0, Balance: 0 });
    expect(items).toMatchObject([{ status: 'closed', memo: 'Gate code 1234' }]);
  });

  it('reads an invoice by its id', async () => {
    const { http, sent } = mockHttp([reply({ Invoice: INVOICE, time: 'x' })]);
    const result = await getInvoice(http, '130');
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/invoice/130`]);
    expect(result.ok && result.value).toEqual(UNIFIED);
  });

  it('leaves the memo out of a voided invoice that had no note', async () => {
    const voided = { ...INVOICE, PrivateNote: 'Voided', TotalAmt: 0 };
    const items = await invoicesFrom(voided);
    expect(Array.isArray(items) && items[0]).not.toHaveProperty('memo');
  });

  // The sandbox answered an invoice made from a statement charge with its subtotal line only.
  it('takes the subtotal from the totals, not from lines that are not returned', async () => {
    const items = await invoicesFrom({ ...INVOICE, Line: [SUBTOTAL_LINE] });
    expect(items).toMatchObject([{ lines: [], subtotal: 9000 }]);
  });

  it('reads the lines of a group, and a description line as 0', async () => {
    const group = {
      Id: '3',
      DetailType: 'GroupLineDetail',
      GroupLineDetail: {
        GroupItemRef: { value: '20' },
        Quantity: 1,
        Line: [{ ...SALES_LINE, Id: '4' }],
      },
    };
    const text = {
      Id: '5',
      Description: 'Thank you',
      DetailType: 'DescriptionOnly',
      DescriptionLineDetail: {},
    };
    const items = await invoicesFrom({ ...INVOICE, Line: [group, text] });
    expect(items).toMatchObject([
      {
        lines: [
          { id: '4', amount: 10000 },
          { id: '5', description: 'Thank you', amount: 0 },
        ],
      },
    ]);
  });

  it('reads a line of a tax inclusive invoice with its tax', async () => {
    const detail = { ...SALES_LINE.SalesItemLineDetail, TaxInclusiveAmt: 110 };
    const items = await invoicesFrom({
      ...INVOICE,
      GlobalTaxCalculation: 'TaxInclusive',
      Line: [{ ...SALES_LINE, SalesItemLineDetail: detail }],
    });
    expect(items).toMatchObject([
      { taxMode: 'inclusive', lines: [{ amount: 11000 }] },
    ]);
  });

  // UK sandbox company, 2026-12-26: UnitPrice is without tax in such an invoice.
  it.each([
    [{ Qty: 2, UnitPrice: 8.335, TaxInclusiveAmt: 20 }, '10'],
    [{ Qty: 3, UnitPrice: 2.7766666667, TaxInclusiveAmt: 10 }, '3.3333333'],
    [{ UnitPrice: 8.33, TaxInclusiveAmt: 9.99 }, '9.99'],
    [{ Qty: 0, UnitPrice: 8.33, TaxInclusiveAmt: 0 }, '8.33'],
  ])('reads the unit price of %j with its tax', async (sold, unitPrice) => {
    const detail = { ItemRef: { value: '4' }, ...sold };
    const items = await invoicesFrom({
      ...INVOICE,
      GlobalTaxCalculation: 'TaxInclusive',
      Line: [{ ...SALES_LINE, SalesItemLineDetail: detail }],
    });
    expect(items).toMatchObject([{ lines: [{ unitPrice }] }]);
  });

  // Canadian sandbox company, 2026-12-24: QuickBooks takes such an invoice, and adds the tax to Amount.
  it('reads a tax inclusive invoice without amounts that include tax as tax exclusive', async () => {
    const items = await invoicesFrom({
      ...INVOICE,
      GlobalTaxCalculation: 'TaxInclusive',
      TotalAmt: 124.3,
      Balance: 124.3,
      TxnTaxDetail: { TotalTax: 24.3 },
      Line: [{ ...SALES_LINE, Amount: 100 }],
    });
    expect(items).toMatchObject([
      {
        taxMode: 'exclusive',
        lines: [{ amount: 10000 }],
        subtotal: 10000,
        taxTotal: 2430,
        total: 12430,
      },
    ]);
  });

  it('reads the tax code of a taxable line as the code of the invoice', async () => {
    const items = await invoicesFrom({
      ...INVOICE,
      TxnTaxDetail: { TxnTaxCodeRef: { value: '3' }, TotalTax: 7.2 },
    });
    const [sales, discount] = UNIFIED.lines;
    expect(items).toEqual([
      { ...UNIFIED, lines: [{ ...sales, taxRateId: '3' }, discount] },
    ]);
  });

  it('reads the tax code each line names, apart from TAX', async () => {
    const discount = {
      ...DISCOUNT_LINE,
      DiscountLineDetail: {
        ...DISCOUNT_LINE.DiscountLineDetail,
        TaxCodeRef: { value: '5' },
      },
    };
    const items = await invoicesFrom({
      ...INVOICE,
      TxnTaxDetail: { TxnTaxCodeRef: { value: '3' }, TotalTax: 7.2 },
      Line: [coded('NON'), coded('7'), discount],
    });
    expect(items).toMatchObject([
      {
        lines: [{ taxRateId: 'NON' }, { taxRateId: '7' }, { taxRateId: '5' }],
      },
    ]);
  });

  // UK and Canadian sandbox companies, 2026-12-23: a bill without a tax code comes back with NON on
  // its lines, a code those companies do not have.
  it('gives a line with NON no tax rate outside the US', async () => {
    const items = await invoicesFrom({
      ...INVOICE,
      GlobalTaxCalculation: 'NotApplicable',
      TxnTaxDetail: {},
      Line: [coded('NON'), coded('7')],
    });
    expect(items).toMatchObject([{ lines: [{}, { taxRateId: '7' }] }]);
    expect(items).not.toHaveProperty('0.lines.0.taxRateId');
  });

  it.each([
    ['TaxExcluded', 'exclusive'],
    ['NotApplicable', 'none'],
  ])('reads %s as %s', async (calculation, taxMode) => {
    const items = await invoicesFrom({
      ...INVOICE,
      GlobalTaxCalculation: calculation,
    });
    expect(items).toMatchObject([{ taxMode }]);
  });

  // Sandbox, 2026-12-20: an invoice created without a tax code comes back with TotalTax 0 only.
  it.each<readonly [JsonValue, string]>([
    [{ TotalTax: 0 }, 'none'],
    [{}, 'none'],
    [{ TotalTax: 7.2 }, 'exclusive'],
    [{ TxnTaxCodeRef: { value: '3' }, TotalTax: 0 }, 'exclusive'],
  ])(
    'reads tax detail %j, without GlobalTaxCalculation, as %s',
    async (detail, taxMode) => {
      const items = await invoicesFrom({ ...INVOICE, TxnTaxDetail: detail });
      expect(items).toMatchObject([{ taxMode }]);
    },
  );

  it.each<readonly [string, JsonValue]>([
    ['an amount finer than the currency', { ...INVOICE, TotalAmt: 97.205 }],
    [
      'a line of a kind it does not know',
      { ...INVOICE, Line: [{ Amount: 1, DetailType: 'DepositLineDetail' }] },
    ],
    [
      'a discount line without an amount',
      { ...INVOICE, Line: [DISCOUNT_WITHOUT_AMOUNT] },
    ],
    [
      'a currency it does not know',
      { ...INVOICE, CurrencyRef: { value: 'usd' } },
    ],
    ...[
      'SalesItemLineDetail',
      'ItemBasedExpenseLineDetail',
      'AccountBasedExpenseLineDetail',
      'DiscountLineDetail',
    ].map((type): readonly [string, JsonValue] => [
      `a ${type} line without its detail`,
      { ...INVOICE, Line: [{ Amount: 1, DetailType: type }] },
    ]),
  ])('refuses %s', async (_, record) => {
    expect(await invoicesFrom(record)).toBe('response_invalid');
  });
});

describe('the credit notes of QuickBooks v3-75', () => {
  it('lists credit memos, with the balance when RemainingCredit is left out', async () => {
    const { DueDate: _dueDate, ...rest } = INVOICE;
    const { http, sent } = mockHttp([reply(found('CreditMemo', rest))]);
    const page = await listCreditNotes(http);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from CreditMemo startposition 1 maxresults 1000',
    ]);
    expect(page.ok && page.value.items).toMatchObject([
      { balance: 4050, allocations: [] },
    ]);
  });

  it('reads a credit memo by its id, with what is left of it as the balance', async () => {
    const { DueDate: _dueDate, ...rest } = INVOICE;
    const memo = { ...rest, Id: '150', RemainingCredit: 30, Balance: 30 };
    const { http, sent } = mockHttp([reply({ CreditMemo: memo, time: 'x' })]);
    const result = await getCreditNote(http, '150');
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/creditmemo/150`]);
    expect(result.ok && result.value).toMatchObject({
      id: '150',
      contactId: 'customer:58',
      balance: 3000,
      allocations: [],
    });
  });
});

const ACCOUNT_LINE = {
  Id: '1',
  Description: 'Fuel',
  Amount: 45.5,
  DetailType: 'AccountBasedExpenseLineDetail',
  AccountBasedExpenseLineDetail: {
    AccountRef: { value: '56', name: 'Fuel' },
    BillableStatus: 'NotBillable',
    TaxCodeRef: { value: 'NON' },
    ClassRef: { value: '7' },
  },
};
const ITEM_LINE = {
  Id: '2',
  Amount: 30,
  DetailType: 'ItemBasedExpenseLineDetail',
  ItemBasedExpenseLineDetail: {
    ItemRef: { value: '11' },
    UnitPrice: 7.5,
    Qty: 4,
    BillableStatus: 'NotBillable',
  },
};
const BILL = {
  Id: '25',
  SyncToken: '0',
  TxnDate: '2026-11-20',
  CurrencyRef: { value: 'USD' },
  VendorRef: { value: '41', name: 'Fuel Depot' },
  APAccountRef: { value: '33' },
  Line: [ACCOUNT_LINE, ITEM_LINE],
  TotalAmt: 75.5,
  Balance: 75.5,
  MetaData: META,
};

describe('the bills of QuickBooks v3-75', () => {
  it('lists bills, with account and item lines, as without tax', async () => {
    const { http, sent } = mockHttp([reply(found('Bill', BILL))]);
    const page = await listBills(http);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from Bill startposition 1 maxresults 1000',
    ]);
    expect(page.ok && page.value.items).toEqual([
      {
        id: '25',
        version: '0',
        ...RECORD,
        status: 'open',
        contactId: 'vendor:41',
        issueDate: '2026-11-20',
        currency: 'USD',
        taxMode: 'none',
        lines: [
          {
            id: '1',
            description: 'Fuel',
            accountId: '56',
            amount: 4550,
            taxRateId: 'NON',
            tracking: [{ categoryId: 'class', optionId: 'class:7' }],
          },
          {
            id: '2',
            itemId: '11',
            quantity: '4',
            unitPrice: '7.5',
            amount: 3000,
            tracking: [],
          },
        ],
        subtotal: 7550,
        taxTotal: 0,
        total: 7550,
        balance: 7550,
      },
    ]);
  });
});

describe('the bills of QuickBooks v3-75, read one at a time', () => {
  it('reads a bill by its id, with its due date', async () => {
    const bill = { ...BILL, DueDate: '2026-12-20' };
    const { http, sent } = mockHttp([reply({ Bill: bill, time: 'x' })]);
    const result = await getBill(http, '25');
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/bill/25`]);
    expect(result.ok && result.value).toMatchObject({ dueDate: '2026-12-20' });
  });
});

describe('the vendor credits of QuickBooks v3-75', () => {
  it('lists vendor credits', async () => {
    const { http, sent } = mockHttp([reply(found('VendorCredit', BILL))]);
    const page = await listVendorCredits(http);
    expect(sent.map(({ query }) => query?.['query'])).toEqual([
      'select * from VendorCredit startposition 1 maxresults 1000',
    ]);
    expect(page.ok && page.value.items).toMatchObject([{ id: '25' }]);
  });

  it('reads a vendor credit by its id', async () => {
    const credit = { ...BILL, Id: '31', Balance: 0, ExchangeRate: 1.25 };
    const { http, sent } = mockHttp([
      reply({ VendorCredit: credit, time: 'x' }),
    ]);
    const result = await getVendorCredit(http, '31');
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/vendorcredit/31`]);
    expect(result.ok && result.value).toMatchObject({
      id: '31',
      status: 'closed',
      contactId: 'vendor:41',
      exchangeRate: '1.25',
      balance: 0,
      allocations: [],
    });
  });
});
