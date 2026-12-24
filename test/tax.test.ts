import { RemoteId } from '@billfold/server';
import type { ListQuery } from '@billfold/server';
import type {
  HttpClient,
  HttpRequest,
  JsonValue,
} from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { tax_rate: rates = {} } = adapterOf(SETTINGS).objects;

const list = async (http: HttpClient, query: ListQuery = {}) => {
  if (rates.list === undefined) {
    throw new Error('The adapter has no list of tax rates.');
  }
  return await rates.list(callContext(http), query);
};

const get = async (http: HttpClient, id: string) => {
  if (rates.get === undefined) {
    throw new Error('The adapter has no read of a tax rate.');
  }
  return await rates.get(callContext(http), RemoteId.parse(id));
};

const META = {
  CreateTime: '2026-11-13T10:25:02-08:00',
  LastUpdatedTime: '2026-11-14T09:00:00-08:00',
};
const TIMES = {
  createdAt: '2026-11-13T18:25:02.000Z',
  updatedAt: '2026-11-14T17:00:00.000Z',
};

const detail = (
  rateId: string,
  type = 'TaxOnAmount',
  order = 0,
): JsonValue => ({
  TaxRateRef: { value: rateId, name: 'x' },
  TaxTypeApplicable: type,
  TaxOrder: order,
});
const rateList = (...details: readonly JsonValue[]): JsonValue => ({
  TaxRateDetail: details,
});

// The fields of the TaxCode page and of the sandbox's codes, with invented names.
const pseudo = (id: string, taxable: boolean, group: boolean): JsonValue => ({
  TaxGroup: group,
  Name: id,
  Taxable: taxable,
  Description: id,
  Id: id,
  MetaData: META,
});
const group = (
  id: string,
  [sales, purchases]: readonly [JsonValue, JsonValue],
  active = true,
): JsonValue => ({
  SyncToken: '0',
  TaxGroup: true,
  Name: `Code ${id}`,
  Taxable: true,
  PurchaseTaxRateList: purchases,
  Active: active,
  Hidden: false,
  Description: `Code ${id}`,
  Id: id,
  SalesTaxRateList: sales,
  TaxCodeConfigType: 'USER_DEFINED',
  MetaData: META,
});
const rate = (id: string, value: number): JsonValue => ({
  Id: id,
  SyncToken: '0',
  Name: `Rate ${id}`,
  Active: true,
  RateValue: value,
  AgencyRef: { value: '1' },
  SpecialTaxType: 'NONE',
  DisplayType: 'ReadOnly',
  MetaData: META,
});
const found = (
  entity: string,
  ...records: readonly JsonValue[]
): JsonValue => ({
  QueryResponse: {
    [entity]: records,
    startPosition: 1,
    maxResults: records.length,
    totalCount: records.length,
  },
  time: 'x',
});
const NONE = rateList();
const CODES = found(
  'TaxCode',
  pseudo('TAX', true, false),
  pseudo('NON', false, false),
  pseudo('CustomSalesTax', true, true),
  group('2', [rateList(detail('3')), NONE]),
  group('3', [rateList(detail('1'), detail('2')), NONE]),
);
const RATES = found('TaxRate', rate('1', 7.1), rate('2', 2), rate('3', 8));
const statementsOf = (sent: readonly HttpRequest[]) =>
  sent.map(({ query }) => query?.['query']);

describe('the tax rates of QuickBooks v3-75', () => {
  it('reads each tax code with one rate, and leaves out those with none', async () => {
    const { http, sent } = mockHttp([reply(CODES), reply(RATES)]);
    expect(await list(http)).toEqual({
      ok: true,
      value: {
        items: [
          {
            id: 'NON',
            ...TIMES,
            status: 'active',
            name: 'NON',
            ratePercent: '0',
          },
          {
            id: '2',
            version: '0',
            ...TIMES,
            status: 'active',
            name: 'Code 2',
            ratePercent: '8',
            appliesTo: ['sales'],
          },
          {
            id: '3',
            version: '0',
            ...TIMES,
            status: 'active',
            name: 'Code 3',
            ratePercent: '9.1',
            appliesTo: ['sales'],
          },
        ],
      },
    });
    expect(statementsOf(sent)).toEqual([
      'select * from TaxCode',
      "select * from TaxRate where Id in ('3', '1', '2') maxresults 1000",
    ]);
  });

  it('adds the rates of a code exactly', async () => {
    const codes = found(
      'TaxCode',
      group('4', [rateList(detail('1'), detail('2')), NONE]),
    );
    const { http } = mockHttp([
      reply(codes),
      reply(found('TaxRate', rate('1', 0.1), rate('2', 0.2))),
    ]);
    const answer = await list(http);
    expect(answer.ok && answer.value.items.map(one => one.ratePercent)).toEqual(
      ['0.3'],
    );
  });

  it('reads a code for sales and purchases at one rate as both, and leaves out one at two rates', async () => {
    const codes = found(
      'TaxCode',
      group('4', [rateList(detail('1')), rateList(detail('1'))]),
      group('5', [rateList(detail('1')), rateList(detail('2'))]),
      group('6', [NONE, rateList(detail('2'))]),
    );
    const { http } = mockHttp([reply(codes), reply(RATES)]);
    const answer = await list(http);
    expect(
      answer.ok &&
        answer.value.items.map(({ id, ratePercent, appliesTo }) => [
          id,
          ratePercent,
          appliesTo,
        ]),
    ).toEqual([
      ['4', '7.1', ['sales', 'purchases']],
      ['6', '2', ['purchases']],
    ]);
  });

  // UK sandbox company, 2026-12-23: the reverse charge codes hold 20 and -20 for purchases.
  it('reads a reverse charge as 0 percent, and leaves out a code below 0', async () => {
    const codes = found(
      'TaxCode',
      group('4', [NONE, rateList(detail('1'), detail('2'))]),
      group('5', [NONE, rateList(detail('2'))]),
    );
    const { http } = mockHttp([
      reply(codes),
      reply(found('TaxRate', rate('1', 20), rate('2', -20))),
    ]);
    const answer = await list(http);
    expect(answer.ok && answer.value.items).toMatchObject([
      { id: '4', ratePercent: '0', appliesTo: ['purchases'] },
    ]);
    expect(answer).toHaveProperty('value.items.length', 1);
  });

  // Canadian sandbox company, 2026-12-24: invoices of 100 with rates of 13, 10 and 5. The tax was
  // 14.3, 24.3, 14.37 (the last rate gave 0.065, rounded) and 28.5.
  it.each([
    ['14.3', ['TaxOnAmount', 'TaxOnTax']],
    ['24.3', ['TaxOnAmount', 'TaxOnAmountPlusTax']],
    ['14.365', ['TaxOnAmount', 'TaxOnTax', 'TaxOnTax']],
    ['28.5', ['TaxOnAmount', 'TaxOnAmount', 'TaxOnAmountPlusTax']],
  ])('compounds to %s percent when charged %j', async (percent, types) => {
    const details = types.map((type, order) =>
      detail(String(order + 1), type, order),
    );
    const codes = found(
      'TaxCode',
      // The order is that of TaxOrder, whatever the order of the list.
      group('4', [rateList(...details.toReversed()), NONE]),
    );
    const values = found('TaxRate', rate('1', 13), rate('2', 10), rate('3', 5));
    const { http } = mockHttp([reply(codes), reply(values)]);
    expect(await list(http)).toMatchObject({
      ok: true,
      value: { items: [{ id: '4', ratePercent: percent }] },
    });
  });

  it.each(['TaxOnTax', 'TaxOnAmountPlusTax', 'Other'])(
    'leaves out a code whose first rate is charged %s',
    async type => {
      const codes = found(
        'TaxCode',
        group('4', [rateList(detail('1', type)), NONE]),
      );
      const { http } = mockHttp([reply(codes), reply(RATES)]);
      expect(await list(http)).toEqual({ ok: true, value: { items: [] } });
    },
  );

  it('leaves out a code with a rate charged in a way that is not known', async () => {
    const codes = found(
      'TaxCode',
      group('4', [rateList(detail('1'), detail('2', 'Other', 1)), NONE]),
    );
    const { http } = mockHttp([reply(codes), reply(RATES)]);
    expect(await list(http)).toEqual({ ok: true, value: { items: [] } });
  });

  it('leaves out a code with a rate that is not found or has no value', async () => {
    const codes = found(
      'TaxCode',
      group('4', [rateList(detail('9')), NONE]),
      group('5', [rateList(detail('7')), NONE]),
    );
    const valueless = {
      Id: '7',
      SyncToken: '0',
      Name: 'Rate 7',
      MetaData: META,
    };
    const { http } = mockHttp([
      reply(codes),
      reply(found('TaxRate', valueless)),
    ]);
    expect(await list(http)).toEqual({ ok: true, value: { items: [] } });
  });

  it('leaves out a code with a rate too fine to write plainly', async () => {
    const codes = found('TaxCode', group('4', [rateList(detail('1')), NONE]));
    const { http } = mockHttp([
      reply(codes),
      reply(found('TaxRate', rate('1', 1e-7))),
    ]);
    expect(await list(http)).toEqual({ ok: true, value: { items: [] } });
  });

  it('refuses the list when a code does not fit the unified rate', async () => {
    const codes = found('TaxCode', pseudo('N'.repeat(300), false, false));
    const { http } = mockHttp([reply(codes)]);
    expect(await list(http)).toMatchObject({
      ok: false,
      error: { code: 'response_invalid' },
    });
  });

  it('lists inactive codes only when asked, from a query of its own', async () => {
    const inactive = group('8', [rateList(detail('1')), NONE], false);
    const first = mockHttp([reply(found('TaxCode', inactive)), reply(RATES)]);
    expect(await list(first.http)).toEqual({ ok: true, value: { items: [] } });

    const second = mockHttp([
      reply(found('TaxCode', group('2', [rateList(detail('3')), NONE]))),
      reply(found('TaxCode', inactive)),
      reply(RATES),
    ]);
    const answer = await list(second.http, { includeArchived: true });
    expect(
      answer.ok && answer.value.items.map(({ id, status }) => [id, status]),
    ).toEqual([
      ['2', 'active'],
      ['8', 'archived'],
    ]);
    expect(statementsOf(second.sent)).toEqual([
      'select * from TaxCode',
      'select * from TaxCode where Active = false',
      "select * from TaxRate where Id in ('3', '1') maxresults 1000",
    ]);
  });

  it('asks for no rates when no code names one, and never for an id with a quote', async () => {
    const codes = found(
      'TaxCode',
      pseudo('NON', false, false),
      group('4', [rateList(detail("1') or ('1")), NONE]),
    );
    const { http, sent } = mockHttp([reply(codes)]);
    const answer = await list(http);
    expect(answer.ok && answer.value.items.map(({ id }) => id)).toEqual([
      'NON',
    ]);
    expect(sent).toHaveLength(1);
  });

  it('refuses a cursor, since a list is one page', async () => {
    const { http, sent } = mockHttp([]);
    expect(await list(http, { cursor: 'abc' })).toMatchObject({
      ok: false,
      error: { code: 'cursor_expired' },
    });
    expect(sent).toHaveLength(0);
  });

  it('passes on a failure to read the codes or the rates', async () => {
    const codes = mockHttp([reply({}, 401)]);
    expect(await list(codes.http)).toMatchObject({ ok: false });
    const rated = mockHttp([reply(CODES), reply({}, 500)]);
    expect(await list(rated.http)).toMatchObject({ ok: false });
    const archived = mockHttp([reply(CODES), reply({}, 500)]);
    expect(await list(archived.http, { includeArchived: true })).toMatchObject({
      ok: false,
    });
  });

  it('reads one rate, inactive or not, and answers not_found for one it does not list', async () => {
    const one = mockHttp([reply(CODES), reply(found('TaxCode')), reply(RATES)]);
    expect(await get(one.http, 'NON')).toMatchObject({
      ok: true,
      value: { id: 'NON', ratePercent: '0' },
    });
    const missing = mockHttp([
      reply(CODES),
      reply(found('TaxCode')),
      reply(RATES),
    ]);
    expect(await get(missing.http, 'TAX')).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    const failed = mockHttp([reply({}, 500)]);
    expect(await get(failed.http, '2')).toMatchObject({ ok: false });
  });
});
