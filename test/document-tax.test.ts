import { BillCreate, InvoiceCreate } from '@billfold/server';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { invoice: invoices = {}, bill: bills = {} } =
  adapterOf(SETTINGS).objects;

// Tax codes in the form the sandbox companies answered on 2026-12-26, with invented names.
const MetaData = {
  CreateTime: '2026-11-13T10:25:02-08:00',
  LastUpdatedTime: '2026-11-14T09:00:00-08:00',
};
const rates = (...ids: readonly string[]) => ({
  TaxRateDetail: ids.map(value => ({ TaxRateRef: { value } })),
});
const PSEUDO = [
  { Id: 'TAX', Name: 'TAX', Taxable: true },
  { Id: 'NON', Name: 'NON', Taxable: false },
];
const US = [
  ...PSEUDO,
  { Id: '2', Name: 'Hill county', SalesTaxRateList: rates('3') },
  { Id: '3', Name: 'Lake county', SalesTaxRateList: rates('1', '2') },
];
const ELSEWHERE = [
  {
    Id: '5',
    Name: 'Standard',
    SalesTaxRateList: rates('5'),
    PurchaseTaxRateList: rates('6'),
  },
  {
    Id: '8',
    Name: 'Reduced',
    SalesTaxRateList: rates('8'),
    PurchaseTaxRateList: rates('9'),
  },
  { Id: '9', Name: 'Sales only', SalesTaxRateList: rates('10') },
];
const codes = (company: readonly object[]) => {
  const TaxCode = company.map(code => ({ ...code, MetaData }));
  return reply({ QueryResponse: { TaxCode } });
};

const HEAD = { post: true, issueDate: '2026-11-13', currency: 'USD' };
const linesWith = (taxRateIds: readonly (string | undefined)[], on: object) =>
  taxRateIds.map(taxRateId => ({
    ...on,
    amount: 10000,
    tracking: [],
    ...(taxRateId === undefined ? {} : { taxRateId }),
  }));
const invoice = (
  taxRateIds: readonly (string | undefined)[],
  taxMode = 'exclusive',
) =>
  InvoiceCreate.parse({
    ...HEAD,
    taxMode,
    contactId: 'customer:58',
    lines: linesWith(taxRateIds, { itemId: '4' }),
  });
const bill = (taxRateIds: readonly (string | undefined)[]) =>
  BillCreate.parse({
    ...HEAD,
    taxMode: 'exclusive',
    contactId: 'vendor:41',
    lines: linesWith(taxRateIds, { accountId: '56' }),
  });

// Every record that a document names is there. The mock saves nothing, so a create that was sent
// ends with an answer that cannot be read.
const FOUND = reply({
  QueryResponse: {},
  Customer: { Id: '58' },
  Vendor: { Id: '41' },
  Item: { Id: '4' },
  Account: { Id: '56' },
});

/** What was sent to create the document, and the issues of a refusal. */
async function create(
  input: InvoiceCreate | BillCreate,
  company: readonly object[],
  isBill = false,
) {
  const { http, sent } = mockHttp([codes(company), FOUND, FOUND, FOUND]);
  const result = await (isBill
    ? bills.create?.(callContext(http), input)
    : invoices.create?.(callContext(http), input));
  const [body] = sent
    .filter(({ method }) => method === 'POST')
    .map(one => (one.body?.kind === 'json' ? one.body.value : undefined));
  const issues =
    result === undefined || result.ok ? undefined : result.error.issues;
  return { body, issues, sent };
}

const saleLine = (code: string) => ({
  Amount: 100,
  DetailType: 'SalesItemLineDetail',
  SalesItemLineDetail: {
    ItemRef: { value: '4' },
    TaxCodeRef: { value: code },
  },
});

describe('the tax of a new QuickBooks document in the US', () => {
  it('names the tax code on the document, and on each line only whether it is taxed', async () => {
    const { body } = await create(invoice(['3', undefined, 'NON', '3']), US);
    expect(body).toMatchObject({
      TxnTaxDetail: { TxnTaxCodeRef: { value: '3' } },
      Line: ['TAX', 'NON', 'NON', 'TAX'].map(saleLine),
    });
    expect(body).not.toHaveProperty('GlobalTaxCalculation');
  });

  it('names no tax code on a document without a taxed line', async () => {
    const { body } = await create(invoice(['NON']), US);
    expect(body).toMatchObject({ Line: [saleLine('NON')] });
    expect(body).not.toHaveProperty('TxnTaxDetail');
  });

  it('refuses a second tax rate, at its line', async () => {
    const { body, issues } = await create(invoice(['3', 'NON', '2']), US);
    expect(body).toBeUndefined();
    expect(issues?.map(({ path }) => path)).toEqual(['lines.2.taxRateId']);
  });

  it('refuses a tax on a purchase, which would be saved without it', async () => {
    const { body, issues } = await create(bill(['3']), US, true);
    expect(body).toBeUndefined();
    expect(issues?.map(({ path }) => path)).toEqual(['taxMode']);
  });
});

describe('the tax of a new QuickBooks document outside the US', () => {
  it('names a tax code on each line of an invoice', async () => {
    const { body } = await create(invoice(['5', '8']), ELSEWHERE);
    expect(body).toMatchObject({
      GlobalTaxCalculation: 'TaxExcluded',
      Line: ['5', '8'].map(saleLine),
    });
    expect(body).not.toHaveProperty('TxnTaxDetail');
  });

  it('names a tax code on a line of a bill', async () => {
    const { body } = await create(bill(['5']), ELSEWHERE, true);
    expect(body).toMatchObject({
      GlobalTaxCalculation: 'TaxExcluded',
      Line: [
        {
          AccountBasedExpenseLineDetail: {
            AccountRef: { value: '56' },
            TaxCodeRef: { value: '5' },
          },
        },
      ],
    });
  });

  it('refuses a line without a tax rate, at that line', async () => {
    const { body, issues } = await create(invoice(['5', undefined]), ELSEWHERE);
    expect(body).toBeUndefined();
    expect(issues?.map(({ path }) => path)).toEqual(['lines.1.taxRateId']);
  });
});

// The amounts and the answers are those of the UK and Canadian sandbox companies, 2026-12-26.
const details = (...all: readonly (readonly [string, string])[]) => ({
  TaxRateDetail: all.map(([value, TaxTypeApplicable], TaxOrder) => ({
    TaxRateRef: { value },
    TaxTypeApplicable,
    TaxOrder,
  })),
});
const ON = 'TaxOnAmount';
const INSIDE = [
  { Id: '5', Name: 'Twenty', SalesTaxRateList: details(['20', ON]) },
  { Id: '8', Name: 'Zero', SalesTaxRateList: details(['0', ON]) },
  {
    Id: '9',
    Name: 'Two',
    SalesTaxRateList: details(['20', ON], ['10', 'TaxOnAmountPlusTax']),
  },
  { Id: '7', Name: 'No value', SalesTaxRateList: details(['77', ON]) },
];
const RATES = reply({
  QueryResponse: {
    TaxRate: [20, 10, 0].map(RateValue => ({
      Id: String(RateValue),
      RateValue,
    })),
  },
});

interface Sold {
  readonly taxRateId: string;
  readonly amount: number;
  readonly quantity?: string;
  readonly unitPrice?: string;
}

/** The body of an invoice whose amounts include tax, and the issues of a refusal. */
async function createInside(lines: readonly Sold[], currency = 'GBP') {
  const { http, sent } = mockHttp([codes(INSIDE), RATES, FOUND, FOUND]);
  const input = InvoiceCreate.parse({
    ...HEAD,
    currency,
    taxMode: 'inclusive',
    contactId: 'customer:58',
    lines: lines.map(line => ({ ...line, itemId: '4', tracking: [] })),
  });
  const result = await invoices.create?.(callContext(http), input);
  const body = sent
    .filter(({ method }) => method === 'POST')
    .map(one => (one.body?.kind === 'json' ? one.body.value : undefined))[0];
  return { body, issues: result?.ok === false ? result.error.issues : [] };
}

const taxLine = (value: string, Amount: number, NetAmountTaxable: number) => ({
  Amount,
  DetailType: 'TaxLineDetail',
  TaxLineDetail: {
    TaxRateRef: { value },
    PercentBased: true,
    NetAmountTaxable,
  },
});
const inside = (Amount: number, detail: object) => ({
  Amount,
  SalesItemLineDetail: detail,
});

describe('a new QuickBooks invoice whose amounts include tax', () => {
  // QuickBooks works out 5.00 for three times 9.99, and a total of 29.99. It does so again when it is
  // given the tax of each rate without TotalTax.
  it('has the total of the amounts that were given', async () => {
    const line = { taxRateId: '5', amount: 999 };
    const { body } = await createInside([line, line, line]);
    const sent = inside(8.33, { TaxInclusiveAmt: 9.99 });
    expect(body).toMatchObject({
      GlobalTaxCalculation: 'TaxInclusive',
      TxnTaxDetail: { TotalTax: 4.98, TaxLine: [taxLine('20', 4.98, 24.99)] },
      Line: [sent, sent, sent],
    });
  });

  it('has the tax of every rate, with those of two codes added up', async () => {
    const { body } = await createInside([
      { taxRateId: '5', amount: 12000 },
      { taxRateId: '8', amount: 1000 },
      { taxRateId: '9', amount: 13200 },
    ]);
    expect(body).toMatchObject({
      TxnTaxDetail: {
        TotalTax: 52,
        TaxLine: [
          taxLine('20', 40, 200),
          taxLine('0', 0, 10),
          taxLine('10', 12, 100),
        ],
      },
      Line: [{ Amount: 100 }, { Amount: 10 }, { Amount: 100 }],
    });
  });

  it('takes the tax out of a negative amount and of an amount without decimals', async () => {
    const taxRateId = '5';
    const less = await createInside([
      { taxRateId, amount: 10000 },
      { taxRateId, amount: -999 },
    ]);
    const yen = await createInside([{ taxRateId, amount: 999 }], 'JPY');
    expect(less.body).toMatchObject({
      Line: [{ Amount: 83.33 }, { Amount: -8.33 }],
      TxnTaxDetail: { TaxLine: [taxLine('20', 15.01, 75)] },
    });
    expect(yen.body).toMatchObject({
      Line: [inside(833, { TaxInclusiveAmt: 999 })],
      TxnTaxDetail: { TaxLine: [taxLine('20', 166, 833)] },
    });
  });

  // QuickBooks refuses a line whose Amount is not UnitPrice times Qty (fault 6070).
  it.each([
    [{ quantity: '2', unitPrice: '10', amount: 2000 }, 8.335, 16.67],
    [{ unitPrice: '9.99', amount: 999 }, 8.33, 8.33],
    [{ quantity: '3', unitPrice: '3.333', amount: 1000 }, 2.7766666667, 8.33],
    [{ quantity: '0', unitPrice: '10', amount: 0 }, 10, 0],
  ])('sends the unit price of %j without tax', async (line, price, amount) => {
    const { body } = await createInside([{ taxRateId: '5', ...line }]);
    expect(body).toMatchObject({
      Line: [inside(amount, { UnitPrice: price })],
    });
  });

  it('refuses a unit price that does not make the amount', async () => {
    const line = { quantity: '2', unitPrice: '10', amount: 2001 };
    const { body, issues } = await createInside([{ taxRateId: '5', ...line }]);
    expect(body).toBeUndefined();
    expect(issues?.map(({ path }) => path)).toEqual(['lines.0']);
  });

  it('refuses a tax rate without a known value', async () => {
    const { body, issues } = await createInside([
      { taxRateId: '7', amount: 999 },
    ]);
    expect(body).toBeUndefined();
    expect(issues?.map(({ path }) => path)).toEqual(['lines.0.taxRateId']);
  });

  it('is refused in the US', async () => {
    const { body, issues } = await create(invoice(['3'], 'inclusive'), US);
    expect(body).toBeUndefined();
    expect(issues?.map(({ path }) => path)).toEqual(['taxMode']);
  });

  it('is refused when the tax rates cannot be read', async () => {
    const { http } = mockHttp([codes(INSIDE), reply({}, 403)]);
    const input = invoice(['5'], 'inclusive');
    const result = await invoices.create?.(callContext(http), input);
    expect(result?.ok === false && result.error.code).toBe('permission_denied');
  });
});

describe('a tax rate that a new QuickBooks document cannot have', () => {
  it.each([
    ['is not there', invoice(['99']), ELSEWHERE, false],
    ['stands for another one', invoice(['TAX']), US, false],
    ['is for sales only, on a bill', bill(['9']), ELSEWHERE, true],
  ])('is refused when it %s', async (_, input, company, isBill) => {
    const { body, issues } = await create(input, company, isBill);
    expect(body).toBeUndefined();
    expect(issues).toEqual([
      {
        path: 'lines.0.taxRateId',
        message: 'No tax rate for this type of document has this id.',
      },
    ]);
  });

  it('is refused in a document without tax, and nothing is sent', async () => {
    const { issues, sent } = await create(invoice(['5'], 'none'), ELSEWHERE);
    expect(sent).toEqual([]);
    expect(issues?.map(({ path }) => path)).toEqual(['lines.0.taxRateId']);
  });

  it('is not looked for when the tax codes cannot be read', async () => {
    const { http, sent } = mockHttp([reply({}, 403)]);
    const result = await invoices.create?.(callContext(http), invoice(['5']));
    expect(result?.ok === false && result.error.code).toBe('permission_denied');
    expect(sent).toHaveLength(1);
  });
});
