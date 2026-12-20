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

export const ACCOUNT = {
  ...READS,
  fields: readOnly(
    [...RECORD, 'code', 'name', 'description', 'type', 'currency', 'parentId'],
    // TaxCodeRef names a tax code, not a tax rate.
    ['taxRateId'],
  ),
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

export const CONTACT = {
  ...READS,
  fields: readOnly(
    [
      ...RECORD,
      'name',
      'isCustomer',
      'isVendor',
      'companyName',
      'firstName',
      'lastName',
      'email',
      'phone',
      'website',
      'currency',
      'addresses',
      ...ADDRESS.map(name => `addresses.${name}`),
    ],
    ['taxNumber', 'accountNumber'],
  ),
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
