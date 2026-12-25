import { capabilitiesOf, ok } from '@billfold/server/connector';
import type { Capabilities, FieldCapability } from '@billfold/server';
import type {
  Adapter,
  CallContext,
  Inspection,
  Result,
} from '@billfold/server/connector';
import type { Settings } from '../options';
import { readOf } from './request';
import { PreferencesResponse } from './vendor/company';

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
  change: (fields: Fields) => Fields,
): Capabilities['objects'] {
  return Object.fromEntries(
    Object.entries(capabilities.objects).map(([type, can]) => [
      type,
      { ...can, fields: change(can.fields) },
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

/** What the company can do: only its home currency when multicurrency is off. */
export async function inspect(
  settings: Settings,
  adapter: Adapter,
  ctx: CallContext,
): Promise<Result<Inspection>> {
  const answer = await ctx.http.json(
    readOf(settings, ctx, {
      path: 'preferences',
      operation: 'company.inspect',
    }),
    PreferencesResponse,
  );
  if (!answer.ok) {
    return answer;
  }
  return ok({
    adapterId: adapter.id,
    capabilities: narrowed(
      capabilitiesOf(adapter),
      answer.value.value.Preferences,
    ),
  });
}
