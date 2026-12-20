// CompanyInfo and Preferences to the unified CompanyInfo.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/companyinfo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/preferences
// QuickBooks names only the month the fiscal year starts in, so it starts on day 1. Country (a code
// of three letters on the page) and DefaultTimeZone are left out until a sandbox call shows them.

import { CompanyInfo } from 'billfold';
import type { TenantId } from 'billfold';
import { MONTHS } from '../vendor/company';
import type {
  CompanyInfoResponse,
  PreferencesResponse,
} from '../vendor/company';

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
    ...(currency.MultiCurrencyEnabled === undefined
      ? {}
      : { multiCurrency: currency.MultiCurrencyEnabled }),
  });
}
