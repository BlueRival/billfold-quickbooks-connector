// The parts of CompanyInfo and Preferences that the connector reads.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/companyinfo
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/preferences

import { z } from 'zod';

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const CompanyInfoResponse = z.object({
  CompanyInfo: z.object({
    CompanyName: z.string().min(1),
    LegalName: z.string().optional(),
    FiscalYearStartMonth: z.enum(MONTHS),
    EmployerId: z.string().optional(),
    Country: z.string().optional(),
    DefaultTimeZone: z.string().optional(),
  }),
});
export type CompanyInfoResponse = z.infer<typeof CompanyInfoResponse>;

export const PreferencesResponse = z.object({
  Preferences: z.object({
    // In the sample response of the Preferences page, which says AccountingInfoPrefs is for Plus
    // editions only; elsewhere it can be missing. The sandbox sent both on 2026-12-20.
    AccountingInfoPrefs: z
      .object({
        ClassTrackingPerTxnLine: z.boolean().optional(),
        TrackDepartments: z.boolean().optional(),
      })
      .optional(),
    CurrencyPrefs: z.object({
      HomeCurrency: z.object({ value: z.string() }),
      MultiCurrencyEnabled: z.boolean().optional(),
    }),
    // PartnerTaxEnabled is there, true or false, in a company with automated sales tax.
    TaxPrefs: z
      .object({ PartnerTaxEnabled: z.boolean().optional() })
      .optional(),
  }),
});
export type PreferencesResponse = z.infer<typeof PreferencesResponse>;
