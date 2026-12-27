// Customer and Vendor to the unified Contact.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/customer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendor
// QuickBooks keeps customers and vendors apart, so each is one contact with one role, and its id
// names the role: `customer:<Id>` or `vendor:<Id>`. BillAddr is the billing address and ShipAddr
// the shipping address. Line4 and Line5 have no unified field and are not read.
// Writes (sandbox calls, 2026-12-20): a vendor has no ShipAddr, and one sent is dropped without an
// error, so the connector refuses it. An address sent replaces the whole address. AcctNum, the
// account number, is a vendor field of at most 100 characters; a customer has none, so the
// connector refuses one. CurrencyRef is set on create, also to a currency the company has not used
// before; one sent on update is ignored without an error (sandbox calls, 2026-12-23).

import { Contact } from '@billfold/server';
import type { Address, ContactUpdate } from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import type { Customer, PhysicalAddress, Vendor } from '../vendor/contact';
import type { Body } from '../writes';
import { activeOf, countryFrom, present, timesOf } from './common';
import type { Issue } from './common';

export const ROLES = ['customer', 'vendor'] as const;
export type Role = (typeof ROLES)[number];

function addressesOf(
  kind: 'billing' | 'shipping',
  address: PhysicalAddress | undefined,
): readonly object[] {
  return address === undefined
    ? []
    : [
        present({
          kind,
          line1: address.Line1,
          line2: address.Line2,
          line3: address.Line3,
          city: address.City,
          region: address.CountrySubDivisionCode,
          postalCode: address.PostalCode,
          country: address.Country,
          ...countryFrom(address.Country),
        }),
      ];
}

const bothOf = (
  billing: PhysicalAddress | undefined,
  shipping: PhysicalAddress | undefined,
): readonly object[] => [
  ...addressesOf('billing', billing),
  ...addressesOf('shipping', shipping),
];

/** The unified contact, or nothing when the record has no unified equivalent. */
export function contactFrom(
  role: Role,
  record: Customer | Vendor,
): Contact | undefined {
  const { MetaData } = record;
  // The fields that only one of the two roles has.
  const { ShipAddr, AcctNum }: Partial<Customer & Vendor> = record;
  const found = Contact.safeParse(
    present({
      id: `${role}:${record.Id}`,
      version: record.SyncToken,
      ...timesOf(MetaData),
      status: record.Active ? 'active' : 'archived',
      name: record.DisplayName,
      isCustomer: role === 'customer',
      isVendor: role === 'vendor',
      companyName: record.CompanyName,
      firstName: record.GivenName,
      lastName: record.FamilyName,
      email: record.PrimaryEmailAddr?.Address,
      phone: record.PrimaryPhone?.FreeFormNumber,
      website: record.WebAddr?.URI,
      accountNumber: AcctNum,
      currency: record.CurrencyRef?.value,
      addresses: bothOf(record.BillAddr, ShipAddr),
    }),
  );
  return found.data;
}

const TEXTS = [
  ['name', 'DisplayName'],
  ['companyName', 'CompanyName'],
  ['firstName', 'GivenName'],
  ['lastName', 'FamilyName'],
] as const;

const WRAPPED = [
  ['email', 'PrimaryEmailAddr', 'Address'],
  ['phone', 'PrimaryPhone', 'FreeFormNumber'],
  ['website', 'WebAddr', 'URI'],
  ['currency', 'CurrencyRef', 'value'],
] as const;

/** The unified path of each field a contact write sends, by its QuickBooks name. */
export const CONTACT_FIELDS: ReadonlyMap<string, string> = new Map([
  ...[...TEXTS, ...WRAPPED].map(([from, to]) => [to, from] as const),
  ['AcctNum', 'accountNumber'],
  ['Active', 'status'],
]);

/** Where each kind of address goes, for each role. */
const SLOTS: Readonly<Record<Role, Partial<Record<Address['kind'], string>>>> =
  {
    customer: { billing: 'BillAddr', shipping: 'ShipAddr' },
    vendor: { billing: 'BillAddr' },
  };

const NO_VALUE = 'This connection cannot write this value.';

function addressTo(address: Address): Body {
  const fields = {
    Line1: address.line1,
    Line2: address.line2,
    Line3: address.line3,
    City: address.city,
    CountrySubDivisionCode: address.region,
    PostalCode: address.postalCode,
    Country: address.country,
  };
  return Object.fromEntries(
    Object.entries(fields).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );
}

type Entry = readonly [string, JsonValue];

/** Each address where the role keeps it. One of a kind the role does not keep, or a second of one kind, is an issue. */
function addressesTo(
  role: Role,
  addresses: readonly Address[],
): { readonly entries: readonly Entry[]; readonly issues: readonly Issue[] } {
  const placed = addresses.map(({ kind }, index) => {
    const isFirst = addresses.findIndex(other => other.kind === kind) === index;
    return isFirst ? SLOTS[role][kind] : undefined;
  });
  return {
    entries: addresses.flatMap((address, index) => {
      const slot = placed[index];
      return slot === undefined ? [] : [[slot, addressTo(address)] as const];
    }),
    issues: placed.flatMap((slot, index) =>
      slot === undefined
        ? [{ path: `addresses.${String(index)}.kind`, message: NO_VALUE }]
        : [],
    ),
  };
}

/** The account number, which only a vendor keeps. */
function accountNumberTo(
  role: Role,
  value: string | undefined,
): { readonly entries: readonly Entry[]; readonly issues: readonly Issue[] } {
  if (value === undefined) {
    return { entries: [], issues: [] };
  }
  return role === 'vendor'
    ? { entries: [['AcctNum', value]], issues: [] }
    : { entries: [], issues: [{ path: 'accountNumber', message: NO_VALUE }] };
}

/** The fields of a customer or vendor from the unified fields given, and what cannot be written. */
export function contactBody(
  role: Role,
  fields: ContactUpdate,
): { readonly body: Body; readonly issues: readonly Issue[] } {
  const texts = TEXTS.flatMap(([from, to]): Entry[] => {
    const value = fields[from];
    return value === undefined ? [] : [[to, value]];
  });
  const wrapped = WRAPPED.flatMap(([from, to, inner]): Entry[] => {
    const value = fields[from];
    return value === undefined ? [] : [[to, { [inner]: value }]];
  });
  const account = accountNumberTo(role, fields.accountNumber);
  const { entries, issues } = addressesTo(role, fields.addresses ?? []);
  return {
    body: Object.fromEntries([
      ...Object.entries(activeOf(fields.status)),
      ...texts,
      ...wrapped,
      ...account.entries,
      ...entries,
    ]),
    issues: [...account.issues, ...issues],
  };
}
