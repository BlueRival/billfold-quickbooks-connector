import { ok } from '@billfold/server/connector';
import type {
  CallContext,
  CompanyHandler,
  Result,
} from '@billfold/server/connector';
import type { Settings } from '../options';
import { companyFrom } from './map/company';
import { readOf } from './request';
import { CompanyInfoResponse, PreferencesResponse } from './vendor/company';

export interface CompanyRecords {
  readonly info: CompanyInfoResponse;
  readonly preferences: PreferencesResponse;
}

/** The two records that describe the company. */
export async function companyRecords(
  ctx: CallContext,
  settings: Settings,
  operation: string,
): Promise<Result<CompanyRecords>> {
  const infoPath = `companyinfo/${encodeURIComponent(ctx.tenant.tenantId)}`;
  const info = await ctx.http.json(
    readOf(settings, ctx, { path: infoPath, operation }),
    CompanyInfoResponse,
  );
  if (!info.ok) {
    return info;
  }
  const preferences = await ctx.http.json(
    readOf(settings, ctx, { path: 'preferences', operation }),
    PreferencesResponse,
  );
  return preferences.ok
    ? ok({ info: info.value.value, preferences: preferences.value.value })
    : preferences;
}

/** Reads the company: its name from CompanyInfo, its home currency from Preferences. */
export function companyOf(settings: Settings): CompanyHandler {
  return {
    get: async ctx => {
      const found = await companyRecords(ctx, settings, 'company.get');
      return found.ok
        ? ok(
            companyFrom(
              ctx.tenant.tenantId,
              found.value.info,
              found.value.preferences,
            ),
          )
        : found;
    },
  };
}
