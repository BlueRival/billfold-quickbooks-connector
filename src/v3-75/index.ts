// The adapter for version 3 of the Accounting API at minor version 75.
// Limits written from https://developer.intuit.com/app/developer/qbo/docs/learn/limits-and-throttles:
// "500 requests per minute per realm ID" and "10 requests per second, per realm ID and app".

import { AdapterId } from '@billfold/server/connector';
import type { Adapter } from '@billfold/server/connector';
import type { Settings } from '../options';
import { accountsOf } from './account';
import {
  ACCOUNT,
  BANK_TRANSACTION,
  BILL,
  BILL_PAYMENT,
  CONTACT,
  CREDIT_NOTE,
  ESTIMATE,
  INVOICE,
  ITEM,
  JOURNAL_ENTRY,
  LEDGER_LINE,
  PAYMENT,
  PURCHASE_ORDER,
  REFUND,
  TAX_RATE,
  TRACKING_CATEGORY,
  TRACKING_OPTION,
  VENDOR_CREDIT,
  VENDOR_REFUND,
} from './capabilities';
import { bankTransactionsOf } from './bank';
import { classify } from './classify';
import { companyOf } from './company';
import { contactsOf } from './contact';
import {
  billsOf,
  creditNotesOf,
  estimatesOf,
  invoicesOf,
  purchaseOrdersOf,
  vendorCreditsOf,
} from './document';
import { itemsOf } from './item';
import { journalEntriesOf } from './journal';
import { ledgerOf } from './ledger';
import { billPaymentsOf, paymentsOf } from './payment';
import { refundsOf, vendorRefundsOf } from './refund';
import { reportsOf } from './reports';
import { taxRatesOf } from './tax';
import { taxWrites } from './tax-writes';
import { categories, optionsOf } from './tracking';

// The vendor computes the reports that list the cash basis; core computes the others on accrual.
const BOTH_BASES = { basis: ['accrual', 'cash'] } as const;
const ACCRUAL = { basis: ['accrual'] } as const;

// The types that webhooks.ts reads webhooks for.
const TOLD = { webhooks: true } as const;

const CAPABILITIES: Adapter['capabilities'] = {
  contactRoles: 'separate',
  currencies: 'any',
  objects: {
    account: { ...ACCOUNT, ...TOLD },
    contact: { ...CONTACT, ...TOLD },
    item: { ...ITEM, ...TOLD },
    tracking_category: TRACKING_CATEGORY,
    tracking_option: { ...TRACKING_OPTION, ...TOLD },
    tax_rate: TAX_RATE,
    invoice: { ...INVOICE, ...TOLD },
    credit_note: { ...CREDIT_NOTE, ...TOLD },
    bill: { ...BILL, ...TOLD },
    vendor_credit: { ...VENDOR_CREDIT, ...TOLD },
    estimate: { ...ESTIMATE, ...TOLD },
    purchase_order: { ...PURCHASE_ORDER, ...TOLD },
    payment: { ...PAYMENT, ...TOLD },
    bill_payment: { ...BILL_PAYMENT, ...TOLD },
    refund: { ...REFUND, ...TOLD },
    vendor_refund: { ...VENDOR_REFUND, ...TOLD },
    bank_transaction: { ...BANK_TRANSACTION, ...TOLD },
    journal_entry: { ...JOURNAL_ENTRY, ...TOLD },
    ledger_line: LEDGER_LINE,
  },
  reports: {
    trial_balance: BOTH_BASES,
    profit_and_loss: BOTH_BASES,
    balance_sheet: BOTH_BASES,
    general_ledger: ACCRUAL,
    aged_receivables: ACCRUAL,
    aged_payables: ACCRUAL,
  },
};

const LIMITS: Adapter['limits'] = [
  { kind: 'rate', scope: 'tenant', limit: 500, windowMs: 60_000 },
  { kind: 'rate', scope: 'tenant', limit: 10, windowMs: 1000 },
];

const objectsOf = (settings: Settings): Adapter['objects'] => ({
  account: accountsOf(settings),
  contact: contactsOf(settings),
  item: itemsOf(settings),
  tracking_category: categories,
  tracking_option: optionsOf(settings),
  tax_rate: { ...taxRatesOf(settings), ...taxWrites(settings) },
  invoice: invoicesOf(settings),
  credit_note: creditNotesOf(settings),
  bill: billsOf(settings),
  vendor_credit: vendorCreditsOf(settings),
  estimate: estimatesOf(settings),
  purchase_order: purchaseOrdersOf(settings),
  payment: paymentsOf(settings),
  bill_payment: billPaymentsOf(settings),
  refund: refundsOf(settings),
  vendor_refund: vendorRefundsOf(settings),
  bank_transaction: bankTransactionsOf(settings),
  journal_entry: journalEntriesOf(settings),
});

export function adapterOf(settings: Settings): Adapter {
  return {
    id: AdapterId.parse('v3-75'),
    capabilities: CAPABILITIES,
    limits: LIMITS,
    classify,
    company: companyOf(settings),
    objects: objectsOf(settings),
    ledger: ledgerOf(settings),
    reports: reportsOf(settings),
  };
}
