import { capabilitiesOf, ok } from '@billfold/server/connector';
import type { Capabilities, FieldCapability, TaxMode } from '@billfold/server';
import type {
  Adapter,
  CallContext,
  Inspection,
  Result,
} from '@billfold/server/connector';
import type { Settings } from '../options';
import { companyRecords } from './company';
import type { PreferencesResponse } from './vendor/company';

type Fields = Readonly<Record<string, FieldCapability>>;

const NOT_WRITTEN = { create: 'unsupported', update: 'unsupported' } as const;

/** A currency that is written can only be the home one, and no rate is written. */
function homeFields(fields: Fields, home: string): Fields {
  const { currency, exchangeRate } = fields;
  return {
    ...fields,
    ...(currency === undefined || currency.create === 'unsupported'
      ? {}
      : { currency: { ...currency, values: [home] } }),
    ...(exchangeRate === undefined
      ? {}
      : { exchangeRate: { ...exchangeRate, ...NOT_WRITTEN } }),
  };
}

/** Each object with its fields changed. */
function withObjects(
  capabilities: Capabilities,
  change: (fields: Fields, type: string) => Fields,
): Capabilities['objects'] {
  return Object.fromEntries(
    Object.entries(capabilities.objects).map(([type, can]) => [
      type,
      { ...can, fields: change(can.fields, type) },
    ]),
  );
}

const LINE_TRACKING = 'lines.tracking';

// A company that tracks neither classes on lines nor departments has nothing to put in tracking.
function noLineTracking(fields: Fields): Fields {
  return Object.fromEntries(
    Object.entries(fields).map(([name, field]) =>
      name.startsWith(LINE_TRACKING)
        ? [name, { ...field, ...NOT_WRITTEN }]
        : [name, field],
    ),
  );
}

// Sandbox, 2026-12-20: without multicurrency a transaction sent in another currency, or at
// another rate, is saved in the home currency with no rate, and no error. A rate of 1 is not
// kept either: it reads back as nothing.
function homeOnly(capabilities: Capabilities, home: string): Capabilities {
  const objects = withObjects(capabilities, fields => homeFields(fields, home));
  return { ...capabilities, currencies: 'home_only', objects };
}

const SALES = new Set(['invoice', 'credit_note', 'estimate']);
const PURCHASES = new Set([
  'bill',
  'vendor_credit',
  'purchase_order',
  'bank_transaction',
]);

/** The tax modes of a type of document in a company, or nothing for any other type. */
function modesOf(type: string, isUs: boolean): readonly TaxMode[] | undefined {
  if (SALES.has(type)) {
    return isUs ? ['none', 'exclusive'] : ['exclusive', 'inclusive'];
  }
  return PURCHASES.has(type) ? [isUs ? 'none' : 'exclusive'] : undefined;
}

/** The fields of a document that has these tax modes only. */
const taxFields = (fields: Fields, modes: readonly TaxMode[]): Fields =>
  Object.fromEntries(
    Object.entries(fields).map(([name, field]) => {
      if (name === 'taxMode') {
        return [name, { ...field, values: modes }];
      }
      return name === 'lines.taxRateId' && !modes.includes('exclusive')
        ? [name, { ...field, ...NOT_WRITTEN }]
        : [name, field];
    }),
  );

// Sandbox, 2026-12-26: a tax code that a US item names is dropped, with no error.
const withoutItemTax = (fields: Fields): Fields =>
  Object.fromEntries(
    Object.entries(fields).map(([name, field]) =>
      name.endsWith('.taxRateId')
        ? [name, { ...field, ...NOT_WRITTEN }]
        : [name, field],
    ),
  );

// Sandbox, 2026-12-26: a US bill is saved without its tax, and no error, and so are a US purchase and
// deposit (2026-12-28); outside the US a document
// with a line that has no tax code is refused (fault 6000), and a US one whose amounts include tax too. A company that does not say its
// country keeps them all.
function withTax(
  capabilities: Capabilities,
  country: string | undefined,
): Capabilities {
  if (country === undefined) {
    return capabilities;
  }
  const isUs = country === 'US';
  const objects = withObjects(capabilities, (fields, type) => {
    if (type === 'item' && isUs) {
      return withoutItemTax(fields);
    }
    const modes = modesOf(type, isUs);
    return modes === undefined ? fields : taxFields(fields, modes);
  });
  return { ...capabilities, objects };
}

// Sandbox, 2026-12-27: outside the US a new tax rate has no line of the tax return, and nothing says so. With
// automated sales tax, QuickBooks hides the rates that an app makes and puts its own in their place
// (https://developer.intuit.com/hub/blog/2017/12/11/using-quickbooks-online-api-automated-sales-tax).
function withRates(
  { objects, ...capabilities }: Capabilities,
  isOffered: boolean,
): Capabilities {
  const { tax_rate: rates } = objects;
  if (isOffered || rates === undefined) {
    return { ...capabilities, objects };
  }
  const { createKeySeconds: _key, ...entry } = rates;
  const fields = Object.entries(rates.fields).map(
    ([name, field]) => [name, { ...field, ...NOT_WRITTEN }] as const,
  );
  const tax_rate = {
    ...entry,
    operations: rates.operations.filter(one => one !== 'create'),
    fields: Object.fromEntries(fields),
  };
  return { ...capabilities, objects: { ...objects, tax_rate } };
}

/** What the company can do, from its preferences. */
function narrowed(
  capabilities: Capabilities,
  {
    AccountingInfoPrefs: tracks = {},
    CurrencyPrefs,
  }: PreferencesResponse['Preferences'],
): Capabilities {
  const money =
    CurrencyPrefs.MultiCurrencyEnabled === true
      ? capabilities
      : homeOnly(capabilities, CurrencyPrefs.HomeCurrency.value);
  return tracks.ClassTrackingPerTxnLine === true ||
    tracks.TrackDepartments === true
    ? money
    : { ...money, objects: withObjects(money, noLineTracking) };
}

/** What the company can do, from its preferences and its country. */
export async function inspect(
  settings: Settings,
  adapter: Adapter,
  ctx: CallContext,
): Promise<Result<Inspection>> {
  const found = await companyRecords(ctx, settings, 'company.inspect');
  if (!found.ok) {
    return found;
  }
  const { info, preferences } = found.value;
  const { Country: country } = info.CompanyInfo;
  const { TaxPrefs } = preferences.Preferences;
  const capabilities = narrowed(
    capabilitiesOf(adapter),
    preferences.Preferences,
  );
  return ok({
    adapterId: adapter.id,
    capabilities: withRates(
      withTax(capabilities, country),
      country === 'US' && TaxPrefs?.PartnerTaxEnabled === undefined,
    ),
  });
}
