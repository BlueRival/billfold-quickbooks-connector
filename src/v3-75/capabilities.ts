// What this adapter can do with each type of record, in the unified model's terms.

import type { FieldCapability } from '@billfold/server';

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

// A record is archived by a sparse update with Active false (sandbox calls, 2026-12-20).
const ARCHIVE = {
  read: true,
  create: 'unsupported',
  update: 'optional',
} as const;

/** Lists that are read by query, without writes. */
const READS = {
  createModes: [],
  modifiedSince: 'reliable',
  optimisticConcurrency: false,
} as const;

// Deleted transactions are listed from Change Data Capture, which reaches back 30 days.
const TRANSACTION_READS = { ...READS, deletedWithinDays: 30 } as const;

// A second create with the same `requestid` answered the first record after 24 hours (sandbox,
// 2026-12-24). Intuit states no time, so this is what was measured.
const KEYED = { createKeySeconds: 86_400 } as const;

const WRITE = { read: true, create: 'optional', update: 'optional' } as const;
const NEW = { ...READ, create: 'required' } as const;

// Name and Description hold at most 100 characters (the Account page, and fault 2050 in the
// sandbox). A type changes only with a sub type to match, and a sparse update that sends a type
// alone is ignored (sandbox calls, 2026-12-20), so the type is written on create only. CurrencyRef
// is read only.
export const ACCOUNT = {
  ...READS,
  ...KEYED,
  optimisticConcurrency: true,
  fields: {
    ...readOnly(
      [...RECORD, 'currency'],
      // The schema marks an account's TaxCodeRef as QuickBooks Desktop only.
      ['taxRateId'],
    ),
    name: { ...WRITE, create: 'required' as const, maxLength: 100 },
    description: { ...WRITE, maxLength: 100 },
    code: WRITE,
    parentId: WRITE,
    type: { ...READ, create: 'required' as const },
    status: ARCHIVE,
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
// says too. The currency is set on create and cannot change after it (sandbox calls, 2026-12-23).
// The tax id (TaxIdentifier) reads back masked, all but
// its last four characters X (sandbox calls, 2026-12-20), so taxNumber is neither read nor written.
const ROLE = { ...READ, create: 'required' } as const;
const NAME_PART = { ...WRITE, maxLength: 100 } as const;
const ADDRESS_PART = { ...READ, create: 'optional' } as const;

export const CONTACT = {
  ...READS,
  ...KEYED,
  optimisticConcurrency: true,
  fields: {
    ...readOnly([...RECORD, 'addresses.countryCode'], ['taxNumber']),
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
    currency: { ...READ, create: 'optional' as const },
    status: ARCHIVE,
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

const TEXT = { ...WRITE, maxLength: 4000 } as const;

// Name and Sku hold 100 characters, both descriptions 4000 (sandbox, 2026-12-26: fault 2050). An
// item of the type Inventory needs an asset account, a quantity and a first day, which a unified item
// does not have, so it is changed and not created; no item becomes one or stops being one. A side
// needs its account: without one its price is lost or refused. ./inspect takes the tax rates away in
// the US, where an item names none.
const SIDE = {
  unitPrice: WRITE,
  accountId: { ...WRITE, create: 'required' },
  taxRateId: WRITE,
} as const;
const sideOf = (name: string): Readonly<Record<string, FieldCapability>> =>
  Object.fromEntries(
    Object.entries(SIDE).map(([field, can]) => [`${name}.${field}`, can]),
  );

export const ITEM = {
  ...READS,
  ...KEYED,
  optimisticConcurrency: true,
  fields: {
    // Description is the item's own.
    ...readOnly([...RECORD, 'quantityOnHand'], ['sales.description']),
    name: { ...WRITE, create: 'required' as const, maxLength: 100 },
    code: { ...WRITE, maxLength: 100 },
    description: TEXT,
    type: {
      ...WRITE,
      create: 'required' as const,
      values: ['non_inventory', 'service'],
    },
    status: ARCHIVE,
    sales: WRITE,
    ...sideOf('sales'),
    purchase: WRITE,
    ...sideOf('purchase'),
    'purchase.description': TEXT,
  },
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

// A name holds 100 characters (fault 2050). A record keeps its category, and can move under another
// record but not back to the top (sandbox, 2026-12-27).
export const TRACKING_OPTION = {
  ...READS,
  ...KEYED,
  optimisticConcurrency: true,
  fields: {
    ...readOnly(RECORD, []),
    categoryId: {
      ...READ,
      create: 'required' as const,
      values: ['class', 'department'],
    },
    name: { ...WRITE, create: 'required' as const, maxLength: 100 },
    parentId: WRITE,
    status: ARCHIVE,
  },
};

// A tax rate is a tax code, and its rate comes from the TaxRate records it names, whose changes do
// not change the code: a list cannot ask for the codes changed since a time. A code has no short
// code apart from its name.
export const TAX_RATE = {
  ...READS,
  ...KEYED,
  modifiedSince: 'none',
  fields: {
    ...readOnly([...RECORD, 'appliesTo'], ['code']),
    name: { ...NEW, maxLength: 100 },
    ratePercent: NEW,
    reportedLikeId: { ...NEW, read: false },
  },
} as const;

const LINE = [
  'id',
  'description',
  'itemId',
  'accountId',
  'quantity',
  'unitPrice',
  'amount',
  'taxRateId',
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
// QuickBooks has no reference field, a discount is its own line, and a line's tax is not stated.
const UNREAD_DOCUMENT = [
  'reference',
  'lines.discountPercent',
  'lines.taxAmount',
];

const CREATE = { ...READ, create: 'optional' } as const;
const CREATE_REQUIRED = { ...READ, create: 'required' } as const;
const WRITE_REQUIRED = { ...WRITE, create: 'required' } as const;

// Every document is posted. One that is changed keeps its contact and its currency (see
// ./map/document-change). DocNumber holds 21 characters and PrivateNote 4000 (sandbox, 2026-12-20:
// one more is fault 2050). QuickBooks works out the tax. ./inspect narrows the tax to what the
// country of the company takes. A sales line names its item; a purchase line names an item or an
// account. An account line holds no item, quantity or unit price. An inventory item line on a bill
// needs a quantity (sandbox, 2026-12-20: fault 6520 without one), and the table cannot tell items
// apart, so every purchase item line needs one.
const DOCUMENT_WRITES = {
  number: { ...WRITE, maxLength: 21 },
  contactId: CREATE_REQUIRED,
  issueDate: WRITE_REQUIRED,
  currency: CREATE_REQUIRED,
  exchangeRate: WRITE,
  taxMode: { ...WRITE_REQUIRED, values: ['none', 'exclusive'] },
  memo: { ...WRITE, maxLength: 4000 },
  lines: WRITE_REQUIRED,
  'lines.description': WRITE,
  'lines.quantity': WRITE,
  'lines.unitPrice': WRITE,
  'lines.amount': WRITE_REQUIRED,
  'lines.taxRateId': WRITE,
} as const;
// A purchase does not give back the amount of a line with its tax, so only a sale is written with
// amounts that include it (sandbox companies in Canada and the UK, 2026-12-26).
const SALE_LINE = {
  taxMode: { ...WRITE_REQUIRED, values: ['none', 'exclusive', 'inclusive'] },
  'lines.itemId': WRITE_REQUIRED,
} as const;
const PURCHASE_LINE = {
  'lines.itemId': { ...WRITE, needs: ['lines.quantity'] },
  'lines.accountId': {
    ...WRITE,
    excludes: ['lines.itemId', 'lines.quantity', 'lines.unitPrice'],
  },
} as const;

/** A document that is read, and written with these fields. */
const documentOf = (
  read: readonly string[],
  unread: readonly string[],
  writes: Readonly<Record<string, FieldCapability>>,
) =>
  ({
    ...TRANSACTION_READS,
    ...KEYED,
    optimisticConcurrency: true,
    createModes: ['posted'],
    fields: { ...readOnly(read, unread), ...DOCUMENT_WRITES, ...writes },
  }) as const;

const OWED = [...DOCUMENT, 'dueDate'];
const OWED_WRITES = { dueDate: WRITE } as const;
export const INVOICE = documentOf(OWED, UNREAD_DOCUMENT, {
  ...OWED_WRITES,
  ...SALE_LINE,
});
export const BILL = documentOf(OWED, UNREAD_DOCUMENT, {
  ...OWED_WRITES,
  ...PURCHASE_LINE,
});

// An estimate and a purchase order are not in the books, so nothing of them is owed. Each is open once it is
// made, and any status follows any other (sandbox, 2026-12-28). An order's DueDate and ExpectedDate are
// dropped with no error.
const ASKED = DOCUMENT.filter(name => name !== 'balance');
const STATUS = { ...WRITE, create: 'unsupported' } as const;
export const ESTIMATE = documentOf([...ASKED, 'expiryDate'], UNREAD_DOCUMENT, {
  ...SALE_LINE,
  expiryDate: WRITE,
  status: {
    ...STATUS,
    values: ['open', 'accepted', 'declined', 'invoiced', 'closed'],
  },
});
export const PURCHASE_ORDER = documentOf(
  ASKED,
  [...UNREAD_DOCUMENT, 'expectedDate'],
  { ...PURCHASE_LINE, status: { ...STATUS, values: ['open', 'closed'] } },
);

// Where a credit was used is recorded on the payment that used it.
const UNREAD_CREDIT = [
  ...UNREAD_DOCUMENT,
  'allocations',
  'allocations.documentId',
  'allocations.amount',
  'allocations.date',
];
export const CREDIT_NOTE = documentOf(DOCUMENT, UNREAD_CREDIT, SALE_LINE);
export const VENDOR_CREDIT = documentOf(DOCUMENT, UNREAD_CREDIT, PURCHASE_LINE);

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

// A payment is created and deleted, never changed, and every one is posted. PaymentRefNum
// and DocNumber hold 21 characters (sandbox, 2026-12-19: 22 is fault 6000), PrivateNote 4000. A
// bill payment names the account it is paid from and pays at least one bill (fault 2020 without
// a line).
const PAYMENT_WRITES = {
  contactId: CREATE_REQUIRED,
  date: CREATE_REQUIRED,
  currency: CREATE_REQUIRED,
  exchangeRate: CREATE,
  amount: CREATE_REQUIRED,
  reference: { ...CREATE, maxLength: 21 },
  memo: { ...CREATE, maxLength: 4000 },
  allocations: CREATE_REQUIRED,
  'allocations.documentId': CREATE_REQUIRED,
  'allocations.amount': CREATE_REQUIRED,
} as const;

/** A payment that is read, and created with these fields. */
const paidOf = (writes: Readonly<Record<string, FieldCapability>>) =>
  ({
    ...TRANSACTION_READS,
    ...KEYED,
    createModes: ['posted'],
    fields: { ...readOnly(PAYMENT_FIELDS, []), ...PAYMENT_WRITES, ...writes },
  }) as const;

// A payment names no day on which it was used, other than its own.
const NO_DAY = readOnly([], ['allocations.date']);
export const PAYMENT = paidOf({
  ...NO_DAY,
  accountId: CREATE,
  'allocations.documentType': {
    ...CREATE_REQUIRED,
    values: ['invoice', 'credit_note', 'journal_entry'],
  },
});
export const BILL_PAYMENT = paidOf({
  ...NO_DAY,
  accountId: CREATE_REQUIRED,
  'allocations.documentType': {
    ...CREATE_REQUIRED,
    values: ['bill', 'vendor_credit', 'journal_entry'],
  },
});

/**
 * A refund pays back one credit, or one payment that was left unused, with its whole amount, and
 * names the account of its money. DocNumber and CheckNum hold 21 characters (sandbox, 2026-12-27).
 */
const repaidOf = (values: readonly string[]) =>
  paidOf({
    accountId: CREATE_REQUIRED,
    allocations: { ...CREATE_REQUIRED, maxItems: 1 },
    'allocations.amount': { ...CREATE_REQUIRED, equals: 'amount' },
    'allocations.documentType': { ...CREATE_REQUIRED, values },
  });
export const REFUND = repaidOf(['credit_note', 'payment']);
export const VENDOR_REFUND = repaidOf(['vendor_credit']);

// Money in or out with no invoice or bill (./bank). A purchase and a deposit have no number of their own:
// DocNumber of the first and CheckNum of the second are the reference, 21 characters each. Money that is
// received names an account on every line. Its contact, direction and account stay when it is changed.
const { number: _number, ...BANK_WRITES } = DOCUMENT_WRITES;
const NOT_CREATED = { ...WRITE, create: 'unsupported' } as const;
export const BANK_TRANSACTION = {
  ...TRANSACTION_READS,
  ...KEYED,
  optimisticConcurrency: true,
  createModes: ['posted'],
  fields: Object.fromEntries(
    Object.entries({
      ...readOnly(
        [...ASKED, 'direction', 'accountId', 'date', 'reference'],
        ['lines.discountPercent', 'lines.taxAmount'],
      ),
      ...BANK_WRITES,
      ...PURCHASE_LINE,
      direction: CREATE_REQUIRED,
      accountId: CREATE_REQUIRED,
      contactId: CREATE,
      date: WRITE_REQUIRED,
      reference: { ...WRITE, maxLength: 21 },
    }).filter(([name]) => name !== 'issueDate'),
  ),
  cases: [
    {
      when: { direction: 'received' },
      fields: {
        'lines.itemId': NOT_CREATED,
        'lines.quantity': NOT_CREATED,
        'lines.unitPrice': NOT_CREATED,
        'lines.accountId': WRITE_REQUIRED,
      },
    },
  ],
} as const;

// Money moved between two accounts (./transfer). A new one is a Transfer, which has no reference; a credit card
// payment has one. An update has to name both accounts and Amount (fault 2020), and keeps the currency.
export const TRANSFER = {
  ...TRANSACTION_READS,
  ...KEYED,
  optimisticConcurrency: true,
  createModes: ['posted'],
  fields: {
    ...readOnly(
      [
        ...RECORD,
        'received',
        'received.amount',
        'received.currency',
        'reference',
      ],
      [],
    ),
    fromAccountId: WRITE_REQUIRED,
    toAccountId: WRITE_REQUIRED,
    date: WRITE_REQUIRED,
    amount: WRITE_REQUIRED,
    currency: CREATE_REQUIRED,
    exchangeRate: WRITE,
    memo: { ...WRITE, maxLength: 4000 },
  },
} as const;

// Every journal entry is posted. One that is changed keeps its currency. The delete does not check the
// SyncToken (sandbox, 2026-12-20), so the connector compares it with the record that it read. A tax
// rate on a line is dropped in the US with no error, so it is not written.
export const JOURNAL_ENTRY = {
  ...TRANSACTION_READS,
  ...KEYED,
  optimisticConcurrency: true,
  createModes: ['posted'],
  fields: {
    ...readOnly(
      [...RECORD, 'lines.id', 'lines.taxRateId', 'lines.taxAmount'],
      [],
    ),
    number: { ...WRITE, maxLength: 21 },
    date: WRITE_REQUIRED,
    currency: CREATE_REQUIRED,
    exchangeRate: WRITE,
    memo: { ...WRITE, maxLength: 4000 },
    lines: WRITE_REQUIRED,
    'lines.accountId': WRITE_REQUIRED,
    'lines.side': WRITE_REQUIRED,
    'lines.amount': WRITE_REQUIRED,
    'lines.description': WRITE,
    'lines.contactId': WRITE,
    'lines.tracking': WRITE,
    'lines.tracking.categoryId': WRITE,
    'lines.tracking.optionId': WRITE,
  },
} as const;

// Ledger lines come from the General Ledger report, which carries no change times.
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
      'tracking',
      'tracking.categoryId',
      'tracking.optionId',
    ],
    [],
  ),
} as const;
