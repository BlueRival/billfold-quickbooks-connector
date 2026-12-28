import type { JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { quickbooks } from '../src';
import { adapterOf } from '../src/v3-75';
import { classify, classifyFor } from '../src/v3-75/classify';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const adapter = adapterOf(SETTINGS);
const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';

// Shaped as the samples on Intuit's CompanyInfo and Preferences pages, with invented values.
const INFO = {
  CompanyInfo: {
    CompanyName: 'Northwind Bakery',
    LegalName: 'Northwind Bakery LLC',
    FiscalYearStartMonth: 'July',
    EmployerId: '12-3456789',
    Country: 'US',
    DefaultTimeZone: 'America/Los_Angeles',
    SyncToken: '4',
  },
};
const preferences = (
  multi?: boolean,
  tracks: Readonly<Record<string, boolean>> = { ClassTrackingPerTxnLine: true },
): JsonValue => ({
  Preferences: {
    AccountingInfoPrefs: tracks,
    CurrencyPrefs: {
      HomeCurrency: { value: 'USD' },
      ...(multi === undefined ? {} : { MultiCurrencyEnabled: multi }),
    },
  },
});

const TRACKING = [
  'lines.tracking',
  'lines.tracking.categoryId',
  'lines.tracking.optionId',
];

/** Inspects a company whose Preferences read gives this answer. */
const inspectWith = async (
  body: JsonValue,
  status = 200,
  info = reply(INFO),
) => {
  const configured = quickbooks.configure(SETTINGS);
  if (!configured.ok) {
    throw new Error('The test options are not valid.');
  }
  const { http } = mockHttp([info, reply(body, status)]);
  return await configured.value.inspect(callContext(http));
};

type Inspected = Awaited<ReturnType<typeof inspectWith>>;

/** The values a written field of a journal entry takes. */
const contactCurrency = (found: Inspected) =>
  found.ok && found.value.capabilities.objects.contact?.fields['currency'];
const journalField = (found: Inspected, name: string) =>
  found.ok && found.value.capabilities.objects.journal_entry?.fields[name];

/** A body with one error of the Accounting API. */
// The form of a Fault as the sandbox returned it on 2026-12-20, with the text shortened.
const fault = (code: string, element = ''): string =>
  JSON.stringify({
    Fault: {
      Error: [{ Message: 'Message', Detail: 'Detail', code, element }],
      type: 'ValidationFault',
    },
    time: '2026-12-19T16:41:35.098-08:00',
  });

describe('the company read of QuickBooks v3-75', () => {
  it('reads CompanyInfo and Preferences at minor version 75', async () => {
    const { http, sent } = mockHttp([reply(INFO), reply(preferences(true))]);
    const company = await adapter.company.get(callContext(http));
    expect(sent.map(({ url, query }) => ({ url, query }))).toEqual([
      { url: `${BASE}/companyinfo/4620816365`, query: { minorversion: '75' } },
      { url: `${BASE}/preferences`, query: { minorversion: '75' } },
    ]);
    expect(company.ok && company.value).toEqual({
      tenantId: '4620816365',
      name: 'Northwind Bakery',
      legalName: 'Northwind Bakery LLC',
      homeCurrency: 'USD',
      fiscalYearStartMonth: 7,
      fiscalYearStartDay: 1,
      taxNumber: '12-3456789',
      countryCode: 'US',
      timeZone: 'America/Los_Angeles',
      multiCurrency: true,
    });
  });

  it('leaves out a country or time zone it cannot read', async () => {
    const odd = {
      CompanyInfo: {
        ...INFO.CompanyInfo,
        Country: 'USA',
        DefaultTimeZone: 'Pacific Time',
      },
    };
    const { http } = mockHttp([reply(odd), reply(preferences())]);
    const company = await adapter.company.get(callContext(http));
    expect(
      company.ok && [company.value.countryCode, company.value.timeZone],
    ).toEqual([undefined, undefined]);
  });

  it('leaves out what the company has not set', async () => {
    const bare = {
      CompanyInfo: {
        CompanyName: 'Northwind',
        FiscalYearStartMonth: 'January',
      },
    };
    const { http } = mockHttp([reply(bare), reply(preferences())]);
    const company = await adapterOf({
      ...SETTINGS,
      environment: 'production',
    }).company.get(callContext(http));
    expect(company.ok && company.value).toEqual({
      tenantId: '4620816365',
      name: 'Northwind',
      homeCurrency: 'USD',
      fiscalYearStartMonth: 1,
      fiscalYearStartDay: 1,
    });
  });

  it('hands on a failure of either read', async () => {
    const first = mockHttp([reply({}, 401)]);
    const second = mockHttp([reply(INFO), reply({}, 403)]);
    const one = await adapter.company.get(callContext(first.http));
    const two = await adapter.company.get(callContext(second.http));
    expect([one.ok || one.error.code, two.ok || two.error.code]).toEqual([
      'auth_required',
      'permission_denied',
    ]);
    expect(first.sent).toHaveLength(1);
  });
});

describe('the inspection of a QuickBooks company', () => {
  it('offers every currency only when multicurrency is on', async () => {
    const on = await inspectWith(preferences(true));
    const off = await inspectWith(preferences(false));
    const unset = await inspectWith(preferences());
    expect(
      [on, off, unset].map(
        found => found.ok && found.value.capabilities.currencies,
      ),
    ).toEqual(['any', 'home_only', 'home_only']);
    expect(on.ok && on.value.adapterId).toBe('v3-75');
  });

  // Sandbox, 2026-12-20: without multicurrency a journal entry sent in EUR, or at a rate of 2,
  // is saved in USD with no rate, and no error.
  it('writes only the home currency, and no rate, when multicurrency is off', async () => {
    const off = await inspectWith(preferences(false));
    const on = await inspectWith(preferences(true));
    expect(journalField(off, 'currency')).toMatchObject({ values: ['USD'] });
    expect(journalField(off, 'exchangeRate')).toEqual({
      read: true,
      create: 'unsupported',
      update: 'unsupported',
    });
    expect(journalField(on, 'currency')).not.toHaveProperty('values');
    expect(journalField(on, 'exchangeRate')).toMatchObject({
      create: 'optional',
    });
    expect(
      off.ok && off.value.capabilities.objects.ledger_line?.fields['currency'],
    ).toEqual({ read: true, create: 'unsupported', update: 'unsupported' });
  });

  // Sandbox, 2026-12-23: a company with one currency refuses a contact in another with 6000, and a
  // change of currency is ignored without an error in every company.
  it('sets the currency of a contact on create only, to the home one when multicurrency is off', async () => {
    const on = await inspectWith(preferences(true));
    const off = await inspectWith(preferences(false));
    const field = { read: true, create: 'optional', update: 'unsupported' };
    expect(contactCurrency(on)).toEqual(field);
    expect(contactCurrency(off)).toEqual({ ...field, values: ['USD'] });
  });

  it.each([
    [{}, 'unsupported'],
    [
      { ClassTrackingPerTxnLine: false, TrackDepartments: false },
      'unsupported',
    ],
    [{ ClassTrackingPerTxnLine: true }, 'optional'],
    [{ TrackDepartments: true }, 'optional'],
  ])(
    'writes tracking on journal lines only when the company tracks it: %j',
    async (tracks, create) => {
      const found = await inspectWith(preferences(true, tracks));
      const writes = TRACKING.map(name => {
        const field = journalField(found, name);
        return field === false ? undefined : field?.create;
      });
      expect(writes).toEqual(TRACKING.map(() => create));
    },
  );

  // Sandbox, 2026-12-26: a US bill is saved without its tax, and no error; outside the US every
  // line of a document needs a tax code (fault 6000).
  it.each([
    ['US', 'invoice', ['none', 'exclusive'], 'optional'],
    ['US', 'credit_note', ['none', 'exclusive'], 'optional'],
    ['US', 'bill', ['none'], 'unsupported'],
    ['US', 'vendor_credit', ['none'], 'unsupported'],
    ['US', 'estimate', ['none', 'exclusive'], 'optional'],
    ['US', 'purchase_order', ['none'], 'unsupported'],
    ['CA', 'invoice', ['exclusive', 'inclusive'], 'optional'],
    ['GB', 'credit_note', ['exclusive', 'inclusive'], 'optional'],
    ['GB', 'bill', ['exclusive'], 'optional'],
    ['CA', 'vendor_credit', ['exclusive'], 'optional'],
    [undefined, 'bill', ['none', 'exclusive'], 'optional'],
  ] as const)(
    'in the country %s, an %s has the tax modes %j, and the tax rate of a line is %s',
    async (Country, type, values, create) => {
      const { Country: _, ...rest } = INFO.CompanyInfo;
      const CompanyInfo = Country === undefined ? rest : { ...rest, Country };
      const info = reply({ CompanyInfo });
      const found = await inspectWith(preferences(true), 200, info);
      const fields = found.ok
        ? found.value.capabilities.objects[type]?.fields
        : undefined;
      expect(fields?.['taxMode']).toMatchObject({ values });
      expect(fields?.['lines.taxRateId']).toMatchObject({ create });
    },
  );

  it.each([
    ['US', {}, true],
    ['US', { TaxPrefs: { UsingSalesTax: true } }, true],
    ['US', { TaxPrefs: { PartnerTaxEnabled: true } }, false],
    ['US', { TaxPrefs: { PartnerTaxEnabled: false } }, false],
    ['GB', {}, false],
  ])(
    'in the country %s with %j, whether a tax rate can be created is %s',
    async (Country, prefs, isOffered) => {
      const info = reply({ CompanyInfo: { ...INFO.CompanyInfo, Country } });
      const CurrencyPrefs = { HomeCurrency: { value: 'USD' } };
      const body = { Preferences: { CurrencyPrefs, ...prefs } };
      const found = await inspectWith(body, 200, info);
      const rates = found.ok
        ? found.value.capabilities.objects.tax_rate
        : undefined;
      expect(rates?.operations.includes('create')).toBe(isOffered);
      expect(rates?.fields['name']).toMatchObject({
        create: isOffered ? 'required' : 'unsupported',
      });
    },
  );

  // Sandbox, 2026-12-26: a US item drops the tax code it is given, and no error.
  it.each([
    ['US', 'unsupported'],
    ['GB', 'optional'],
  ])(
    'in the country %s, the tax rate of an item is %s',
    async (Country, create) => {
      const info = reply({ CompanyInfo: { ...INFO.CompanyInfo, Country } });
      const found = await inspectWith(preferences(true), 200, info);
      const fields = found.ok
        ? found.value.capabilities.objects.item?.fields
        : undefined;
      expect(fields?.['sales.taxRateId']).toMatchObject({ create });
      expect(fields?.['purchase.taxRateId']).toMatchObject({ create });
      expect(fields?.['sales.accountId']).toMatchObject({ create: 'required' });
    },
  );

  it('hands on a failure of either read', async () => {
    const first = await inspectWith({}, 401);
    const second = await inspectWith(preferences(), 200, reply({}, 403));
    expect([first, second].map(one => one.ok || one.error.code)).toEqual([
      'auth_required',
      'permission_denied',
    ]);
  });
});

describe('the meaning of an answer of the Accounting API', () => {
  it.each([
    [200, '{}', { kind: 'ok' }],
    [401, '', { kind: 'error', code: 'auth_required' }],
    [403, '', { kind: 'error', code: 'permission_denied' }],
    [404, '', { kind: 'error', code: 'not_found' }],
    [429, '', { kind: 'retry', reason: 'rate_limited', afterMs: 60_000 }],
    [503, '', { kind: 'retry', reason: 'unavailable' }],
    [
      400,
      fault('610'),
      { kind: 'error', code: 'not_found', vendorCode: '610' },
    ],
    [
      400,
      fault('5010'),
      { kind: 'error', code: 'conflict', vendorCode: '5010' },
    ],
    [
      400,
      fault('6240'),
      {
        kind: 'error',
        code: 'rejected',
        reason: 'duplicate_name',
        vendorCode: '6240',
      },
    ],
    [
      400,
      fault('6220'),
      {
        kind: 'error',
        code: 'rejected',
        reason: 'record_in_use',
        vendorCode: '6220',
      },
    ],
    [
      400,
      fault('-11283'),
      { kind: 'error', code: 'plan_restricted', vendorCode: '-11283' },
    ],
    [
      400,
      fault('6000'),
      { kind: 'error', code: 'rejected', reason: 'other', vendorCode: '6000' },
    ],
    [
      400,
      fault('2500'),
      { kind: 'error', code: 'rejected', reason: 'other', vendorCode: '2500' },
    ],
    [
      400,
      fault('2180'),
      { kind: 'error', code: 'rejected', reason: 'other', vendorCode: '2180' },
    ],
    [
      400,
      fault('2050'),
      { kind: 'error', code: 'rejected', reason: 'other', vendorCode: '2050' },
    ],
    [
      400,
      fault('2040'),
      { kind: 'error', code: 'rejected', reason: 'other', vendorCode: '2040' },
    ],
    [
      400,
      fault('6270'),
      { kind: 'error', code: 'rejected', reason: 'other', vendorCode: '6270' },
    ],
    [
      400,
      fault('6520'),
      { kind: 'error', code: 'rejected', reason: 'other', vendorCode: '6520' },
    ],
    [
      400,
      fault('2210'),
      { kind: 'error', code: 'rejected', reason: 'other', vendorCode: '2210' },
    ],
    [
      400,
      '{"Fault":{"Error":[{"code":"","Message":"StaleObjectError : Stale Object Error"}]}}',
      { kind: 'error', code: 'conflict', vendorCode: 'StaleObjectError' },
    ],
    [
      400,
      '{"Fault":{"Error":[{"code":""}]}}',
      { kind: 'error', code: 'internal', vendorCode: '400' },
    ],
    [
      400,
      fault('2020'),
      { kind: 'error', code: 'internal', vendorCode: '2020' },
    ],
    [
      400,
      '{"Fault":{}}',
      { kind: 'error', code: 'internal', vendorCode: '400' },
    ],
    [400, 'not json', { kind: 'error', code: 'internal', vendorCode: '400' }],
  ])('reads %i %s', (status, bodyText, meaning) => {
    expect(classify({ status, headers: {}, bodyText })).toEqual(meaning);
  });
});

const answer = (bodyText: string, status = 400) => ({
  status,
  headers: {},
  bodyText,
});

describe('the field a refusal of the Accounting API names', () => {
  const classifyName = classifyFor(new Map([['Name', 'name']]));

  it('gives the unified path of the element the fault names', () => {
    expect(classifyName(answer(fault('6240', 'Name')))).toEqual({
      kind: 'error',
      code: 'rejected',
      reason: 'duplicate_name',
      vendorCode: '6240',
      paths: ['name'],
    });
  });

  it.each([
    ['an element the table does not name', fault('6000', 'Other')],
    ['an empty element', fault('6000')],
    ['a name of the table object itself', fault('6000', 'constructor')],
  ])('gives no path for %s', (_case, bodyText) => {
    expect(classifyName(answer(bodyText))).toEqual({
      kind: 'error',
      code: 'rejected',
      reason: 'other',
      vendorCode: '6000',
    });
  });

  it('leaves an answer that is not a refusal as it is', () => {
    expect(classifyName(answer('{}', 200))).toEqual({ kind: 'ok' });
  });
});
