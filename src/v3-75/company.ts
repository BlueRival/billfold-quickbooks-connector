import { ok } from '@billfold/server/connector';
import type { CompanyHandler } from '@billfold/server/connector';
import type { Settings } from '../options';
import { companyFrom } from './map/company';
import { readOf } from './request';
import { CompanyInfoResponse, PreferencesResponse } from './vendor/company';

/** Reads the company: its name from CompanyInfo, its home currency from Preferences. */
export function companyOf(settings: Settings): CompanyHandler {
  return {
    get: async ctx => {
      const { tenantId } = ctx.tenant;
      const infoPath = `companyinfo/${encodeURIComponent(tenantId)}`;
      const info = await ctx.http.json(
        readOf(settings, ctx, { path: infoPath, operation: 'company.get' }),
        CompanyInfoResponse,
      );
      if (!info.ok) {
        return info;
      }
      const preferences = await ctx.http.json(
        readOf(settings, ctx, {
          path: 'preferences',
          operation: 'company.get',
        }),
        PreferencesResponse,
      );
      return preferences.ok
        ? ok(companyFrom(tenantId, info.value.value, preferences.value.value))
        : preferences;
    },
  };
}
