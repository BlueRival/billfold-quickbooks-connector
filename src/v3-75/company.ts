import { ok } from 'billfold/connector';
import type { CompanyHandler } from 'billfold/connector';
import type { Settings } from '../options';
import { classify } from './classify';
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
        readOf(settings, ctx, infoPath, 'company.get'),
        CompanyInfoResponse,
        classify,
      );
      if (!info.ok) {
        return info;
      }
      const preferences = await ctx.http.json(
        readOf(settings, ctx, 'preferences', 'company.get'),
        PreferencesResponse,
        classify,
      );
      return preferences.ok
        ? ok(companyFrom(tenantId, info.value.value, preferences.value.value))
        : preferences;
    },
  };
}
