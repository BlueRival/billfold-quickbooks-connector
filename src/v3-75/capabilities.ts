// What this adapter can do with each type of record, in the unified model's terms.

import type { FieldCapability } from 'billfold';

const READ = {
  read: true,
  create: 'unsupported',
  update: 'unsupported',
} as const;
const UNREAD = { ...READ, read: false } as const;

/** Fields that are read and never written, apart from those that are never filled. */
function readOnly(
  read: readonly string[],
  unread: readonly string[],
): Readonly<Record<string, FieldCapability>> {
  return Object.fromEntries([
    ...read.map((name): [string, FieldCapability] => [name, READ]),
    ...unread.map((name): [string, FieldCapability] => [name, UNREAD]),
  ]);
}

const RECORD = ['id', 'version', 'createdAt', 'updatedAt', 'status'];

/** Lists that are read by query, without writes. */
const READS = {
  createModes: [],
  modifiedSince: 'reliable',
  optimisticConcurrency: false,
} as const;

// Deleted transactions are listed from Change Data Capture, which reaches back 30 days.
const TRANSACTION_READS = { ...READS, deletedWithinDays: 30 } as const;

const WRITE = { read: true, create: 'optional', update: 'optional' } as const;

// Name and Description hold at most 100 characters (the Account page, and fault 2050 in the
// sandbox). A type changes only with a sub type to match, and a sparse update that sends a type
// alone is ignored (sandbox calls, 2026-12-20), so the type is written on create only. CurrencyRef
// is read only.
export const ACCOUNT = {
  ...READS,
  optimisticConcurrency: true,
  fields: {
    ...readOnly(
      [...RECORD, 'currency'],
      // TaxCodeRef names a tax code, not a tax rate.
      ['taxRateId'],
    ),
    name: { ...WRITE, create: 'required' as const, maxLength: 100 },
    description: { ...WRITE, maxLength: 100 },
    code: WRITE,
    parentId: WRITE,
    type: { ...READ, create: 'required' as const },
  },
};

const ADDRESS = [
  'kind',
  'line1',
  'line2',
  'line3',
  'city',
  'region',
  'postalCode',
  'country',
  'countryCode',
];

// Name lengths and rules: the Customer and Vendor pages. DisplayName holds at most 500
// characters, GivenName, FamilyName and CompanyName at most 100; neither page sets a limit on
// phone and web address that holds for both. A record keeps its role. An address cannot be
// removed and one sent replaces the whole address (sandbox calls, 2026-12-20), so addresses are
// written on create only; a vendor keeps a billing address only, which a case says. The account
// number is AcctNum, a vendor field of at most 100 characters; a customer has none, which a case
// says too. CurrencyRef and the tax id are not written yet.
const ROLE = { ...READ, create: 'required' } as const;
const NAME_PART = { ...WRITE, maxLength: 100 } as const;
const ADDRESS_PART = { ...READ, create: 'optional' } as const;

export const CONTACT = {
  ...READS,
  optimisticConcurrency: true,
  fields: {
    ...readOnly(
      [...RECORD, 'currency', 'addresses.countryCode'],
      ['taxNumber'],
    ),
    name: { ...WRITE, create: 'required' as const, maxLength: 500 },
    isCustomer: ROLE,
    isVendor: ROLE,
    companyName: NAME_PART,
    firstName: NAME_PART,
    lastName: NAME_PART,
    email: WRITE,
    phone: WRITE,
    website: WRITE,
    accountNumber: { ...WRITE, maxLength: 100 },
    addresses: ADDRESS_PART,
    'addresses.kind': {
      ...ADDRESS_PART,
      create: 'required' as const,
      values: ['billing', 'shipping'],
    },
    ...Object.fromEntries(
      ADDRESS.filter(name => name !== 'kind' && name !== 'countryCode').map(
        (name): [string, FieldCapability] => [
          `addresses.${name}`,
          ADDRESS_PART,
        ],
      ),
    ),
  },
  cases: [
    { when: { isCustomer: true }, fields: { accountNumber: UNREAD } },
    {
      when: { isVendor: true },
      fields: {
        'addresses.kind': {
          ...ADDRESS_PART,
          create: 'required' as const,
          values: ['billing'],
        },
      },
    },
  ],
};

const SIDE = ['unitPrice', 'accountId'];

export const ITEM = {
  ...READS,
  fields: readOnly(
    [
      ...RECORD,
      'name',
      'code',
      'description',
      'type',
      'quantityOnHand',
      'sales',
      'purchase',
      ...SIDE.map(name => `sales.${name}`),
      ...SIDE.map(name => `purchase.${name}`),
      'purchase.description',
    ],
    // Tax code references name tax codes, not tax rates; Description is the item's own.
    ['sales.taxRateId', 'purchase.taxRateId', 'sales.description'],
  ),
};

export const TRACKING_CATEGORY = {
  ...READS,
  // The two categories are fixed and carry no times.
  modifiedSince: 'none',
  fields: readOnly(
    ['id', 'status', 'name', 'kind'],
    ['version', 'createdAt', 'updatedAt'],
  ),
} as const;

export const TRACKING_OPTION = {
  ...READS,
  fields: readOnly([...RECORD, 'categoryId', 'name', 'parentId'], []),
};

// A tax rate is a tax code, and its rate comes from the TaxRate records it names, whose changes do
// not change the code: a list cannot ask for the codes changed since a time. A code has no short
// code apart from its name.
export const TAX_RATE = {
  ...READS,
  modifiedSince: 'none',
  fields: readOnly([...RECORD, 'name', 'ratePercent', 'appliesTo'], ['code']),
} as const;

const LINE = [
  'id',
  'description',
  'itemId',
  'accountId',
  'quantity',
  'unitPrice',
  'amount',
  'tracking',
  'tracking.categoryId',
  'tracking.optionId',
];
const DOCUMENT = [
  ...RECORD,
  'number',
  'contactId',
  'issueDate',
  'currency',
  'exchangeRate',
  'taxMode',
  'memo',
  'lines',
  ...LINE.map(name => `lines.${name}`),
  'subtotal',
  'taxTotal',
  'total',
  'balance',
];
// QuickBooks has no reference field. A discount is its own line, and tax codes are not tax rates.
const UNREAD_DOCUMENT = [
  'reference',
  'lines.discountPercent',
  'lines.taxRateId',
  'lines.taxAmount',
];

/** Invoices and bills. */
const OWED = {
  ...TRANSACTION_READS,
  fields: readOnly([...DOCUMENT, 'dueDate'], UNREAD_DOCUMENT),
};
export const INVOICE = OWED;
export const BILL = OWED;

// Where a credit was used is recorded on the payment that used it.
const CREDIT = {
  ...TRANSACTION_READS,
  fields: readOnly(DOCUMENT, [
    ...UNREAD_DOCUMENT,
    'allocations',
    'allocations.documentId',
    'allocations.amount',
    'allocations.date',
  ]),
};
export const CREDIT_NOTE = CREDIT;
export const VENDOR_CREDIT = CREDIT;

const ALLOCATION = ['documentType', 'documentId', 'amount'];
const PAYMENT_FIELDS = [
  ...RECORD,
  'contactId',
  'date',
  'currency',
  'exchangeRate',
  'amount',
  'accountId',
  'reference',
  'memo',
  'allocations',
  ...ALLOCATION.map(name => `allocations.${name}`),
  'unallocated',
];
const PAID = { ...TRANSACTION_READS, fields: readOnly(PAYMENT_FIELDS, []) };
export const PAYMENT = PAID;
export const BILL_PAYMENT = PAID;

const JOURNAL_LINE = [
  'id',
  'accountId',
  'side',
  'amount',
  'description',
  'contactId',
  'tracking',
  'tracking.categoryId',
  'tracking.optionId',
];
export const JOURNAL_ENTRY = {
  ...TRANSACTION_READS,
  fields: readOnly(
    [
      ...RECORD,
      'number',
      'date',
      'currency',
      'exchangeRate',
      'memo',
      'lines',
      ...JOURNAL_LINE.map(name => `lines.${name}`),
    ],
    // Tax codes are not tax rates.
    ['lines.taxRateId'],
  ),
};

// Ledger lines come from the General Ledger report, which carries no change times. Its tracking
// columns are not settled, so tracking is never filled.
export const LEDGER_LINE = {
  createModes: [],
  modifiedSince: 'none',
  optimisticConcurrency: false,
  fields: readOnly(
    [
      'id',
      'sourceType',
      'sourceId',
      'date',
      'accountId',
      'side',
      'amount',
      'currency',
      'homeAmount',
      'description',
      'contactId',
    ],
    ['tracking', 'tracking.categoryId', 'tracking.optionId'],
  ),
} as const;
