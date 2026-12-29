// The adapter for version 3 of the Accounting API at minor version 75.
// Limits written from https://developer.intuit.com/app/developer/qbo/docs/learn/limits-and-throttles:
// "500 requests per minute per realm ID" and "10 requests per second, per realm ID and app".

import { AdapterId } from '@billfold/server/connector';
import type { Adapter } from '@billfold/server/connector';
import type { Settings } from '../options';
import { accountsOf } from './account';
import { attachmentsOf, FILES, under, underPrefix } from './attachments';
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
  TRANSFER,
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
import { transfersOf } from './transfer';

// The vendor computes the reports that list the cash basis; core computes the others on accrual.
const BOTH_BASES = { basis: ['accrual', 'cash'] } as const;
const ACCRUAL = { basis: ['accrual'] } as const;

// The types that webhooks.ts reads webhooks for.
const TOLD = { webhooks: true } as const;

// The types whose records take files. An account takes none (fault 6000), nor do a class and a department.
const WITH_FILES = { ...TOLD, attachments: FILES } as const;

const CAPABILITIES: Adapter['capabilities'] = {
  contactRoles: 'separate',
  currencies: 'any',
  objects: {
    account: { ...ACCOUNT, ...TOLD },
    contact: { ...CONTACT, ...WITH_FILES },
    item: { ...ITEM, ...WITH_FILES },
    tracking_category: TRACKING_CATEGORY,
    tracking_option: { ...TRACKING_OPTION, ...TOLD },
    tax_rate: TAX_RATE,
    invoice: { ...INVOICE, ...WITH_FILES },
    credit_note: { ...CREDIT_NOTE, ...WITH_FILES },
    bill: { ...BILL, ...WITH_FILES },
    vendor_credit: { ...VENDOR_CREDIT, ...WITH_FILES },
    estimate: { ...ESTIMATE, ...WITH_FILES },
    purchase_order: { ...PURCHASE_ORDER, ...WITH_FILES },
    payment: { ...PAYMENT, ...WITH_FILES },
    bill_payment: { ...BILL_PAYMENT, ...WITH_FILES },
    refund: { ...REFUND, ...WITH_FILES },
    vendor_refund: { ...VENDOR_REFUND, ...WITH_FILES },
    bank_transaction: { ...BANK_TRANSACTION, ...WITH_FILES },
    transfer: { ...TRANSFER, ...WITH_FILES },
    journal_entry: { ...JOURNAL_ENTRY, ...WITH_FILES },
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

const withFiles = <H extends object>(
  handler: H,
  attachments: ReturnType<typeof attachmentsOf>,
) => ({ ...handler, attachments });

// The entities of the types whose ids name one, by the prefix of the id.
const CONTACTS = underPrefix({ customer: 'Customer', vendor: 'Vendor' });
const MONEY = underPrefix({
  purchase: 'Purchase',
  deposit: 'Deposit',
  salesreceipt: 'SalesReceipt',
  refundreceipt: 'RefundReceipt',
});
const MOVES = underPrefix({
  transfer: 'Transfer',
  creditcardpayment: 'CreditCardPaymentTxn',
});

const recordsOf = (settings: Settings): Adapter['objects'] => {
  const on = (type: string) => attachmentsOf(settings, under(type));
  return {
    contact: withFiles(contactsOf(settings), attachmentsOf(settings, CONTACTS)),
    item: withFiles(itemsOf(settings), on('Item')),
    invoice: withFiles(invoicesOf(settings), on('Invoice')),
    credit_note: withFiles(creditNotesOf(settings), on('CreditMemo')),
    bill: withFiles(billsOf(settings), on('Bill')),
    vendor_credit: withFiles(vendorCreditsOf(settings), on('VendorCredit')),
    estimate: withFiles(estimatesOf(settings), on('Estimate')),
    purchase_order: withFiles(purchaseOrdersOf(settings), on('PurchaseOrder')),
    payment: withFiles(paymentsOf(settings), on('Payment')),
    bill_payment: withFiles(billPaymentsOf(settings), on('BillPayment')),
    refund: withFiles(refundsOf(settings), on('Purchase')),
    vendor_refund: withFiles(vendorRefundsOf(settings), on('Deposit')),
    bank_transaction: withFiles(
      bankTransactionsOf(settings),
      attachmentsOf(settings, MONEY),
    ),
    transfer: withFiles(transfersOf(settings), attachmentsOf(settings, MOVES)),
    journal_entry: withFiles(journalEntriesOf(settings), on('JournalEntry')),
  };
};

const objectsOf = (settings: Settings): Adapter['objects'] => ({
  ...recordsOf(settings),
  account: accountsOf(settings),
  tracking_category: categories,
  tracking_option: optionsOf(settings),
  tax_rate: { ...taxRatesOf(settings), ...taxWrites(settings) },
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
