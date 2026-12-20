// CompanyInfo and Preferences to the unified CompanyInfo.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/companyinfo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/preferences
// QuickBooks names only the month the fiscal year starts in, so it starts on day 1.
// The page calls Country a code of three letters, but the sandbox answered `US` and an IANA name in
// DefaultTimeZone (2026-12-20). A value that is not a two-letter code or a time zone this runtime
// knows is left out.

import { CompanyInfo, CountryCode } from 'billfold';
import type { TenantId } from 'billfold';
import { MONTHS } from '../vendor/company';
import type {
  CompanyInfoResponse,
  PreferencesResponse,
} from '../vendor/company';

function countryFrom(country: string | undefined): object {
  const code = CountryCode.safeParse(country);
  return code.success ? { countryCode: code.data } : {};
}

function timeZoneFrom(timeZone: string | undefined): object {
  if (timeZone === undefined) {
    return {};
  }
  try {
    const format = new Intl.DateTimeFormat('en-US', { timeZone });
    return { timeZone: format.resolvedOptions().timeZone };
  } catch {
    return {};
  }
}

export function companyFrom(
  tenantId: TenantId,
  { CompanyInfo: info }: CompanyInfoResponse,
  { Preferences: { CurrencyPrefs: currency } }: PreferencesResponse,
): CompanyInfo {
  return CompanyInfo.parse({
    tenantId,
    name: info.CompanyName,
    ...(info.LegalName === undefined ? {} : { legalName: info.LegalName }),
    homeCurrency: currency.HomeCurrency.value,
    fiscalYearStartMonth: MONTHS.indexOf(info.FiscalYearStartMonth) + 1,
    fiscalYearStartDay: 1,
    ...(info.EmployerId === undefined ? {} : { taxNumber: info.EmployerId }),
    ...countryFrom(info.Country),
    ...timeZoneFrom(info.DefaultTimeZone),
    ...(currency.MultiCurrencyEnabled === undefined
      ? {}
      : { multiCurrency: currency.MultiCurrencyEnabled }),
  });
}
