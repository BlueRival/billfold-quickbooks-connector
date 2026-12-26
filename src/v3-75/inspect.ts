import { capabilitiesOf, ok } from '@billfold/server/connector';
import type { Capabilities, FieldCapability } from '@billfold/server';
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

type OnlyMode = 'none' | 'exclusive';

/** The one tax mode that a document can have, or nothing when it has no single one. */
function onlyMode(type: string, isUs: boolean): OnlyMode | undefined {
  switch (type) {
    case 'invoice':
    case 'credit_note':
      return isUs ? undefined : 'exclusive';
    case 'bill':
    case 'vendor_credit':
      return isUs ? 'none' : 'exclusive';
    default:
      return undefined;
  }
}

/** The fields of a document that has one tax mode only. */
const taxFields = (fields: Fields, mode: OnlyMode): Fields =>
  Object.fromEntries(
    Object.entries(fields).map(([name, field]) => {
      if (name === 'taxMode') {
        return [name, { ...field, values: [mode] }];
      }
      return name === 'lines.taxRateId' && mode === 'none'
        ? [name, { ...field, ...NOT_WRITTEN }]
        : [name, field];
    }),
  );

// Sandbox, 2026-12-26: a US bill is saved without its tax, and no error; outside the US a document
// with a line that has no tax code is refused (fault 6000). A company that does not say its
// country keeps both.
function withTax(
  capabilities: Capabilities,
  country: string | undefined,
): Capabilities {
  if (country === undefined) {
    return capabilities;
  }
  const objects = withObjects(capabilities, (fields, type) => {
    const mode = onlyMode(type, country === 'US');
    return mode === undefined ? fields : taxFields(fields, mode);
  });
  return { ...capabilities, objects };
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
  const capabilities = narrowed(
    capabilitiesOf(adapter),
    preferences.Preferences,
  );
  return ok({
    adapterId: adapter.id,
    capabilities: withTax(capabilities, info.CompanyInfo.Country),
  });
}
