import { capabilitiesOf, ok } from 'billfold/connector';
import type {
  Adapter,
  CallContext,
  Inspection,
  Result,
} from 'billfold/connector';
import type { Settings } from '../options';
import { classify } from './classify';
import { readOf } from './request';
import { PreferencesResponse } from './vendor/company';

/** What the company can do: only its home currency when multicurrency is off. */
export async function inspect(
  settings: Settings,
  adapter: Adapter,
  ctx: CallContext,
): Promise<Result<Inspection>> {
  const answer = await ctx.http.json(
    readOf(settings, ctx, 'preferences', 'company.inspect'),
    PreferencesResponse,
    classify,
  );
  if (!answer.ok) {
    return answer;
  }
  const multi =
    answer.value.value.Preferences.CurrencyPrefs.MultiCurrencyEnabled;
  const capabilities = capabilitiesOf(adapter);
  return ok({
    adapterId: adapter.id,
    capabilities:
      multi === true
        ? capabilities
        : { ...capabilities, currencies: 'home_only' },
  });
}
